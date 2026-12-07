import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Test, TestingModule } from '@nestjs/testing';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { MailService } from '../src/mail/mail.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { WorkerModule } from '../src/worker/worker.module';
import { TEST_QUEUE_SCHEMA } from '../src/test/queue-schema';

/**
 * Whole video journey through the real HTTP API, MinIO, pg-boss and the worker
 * (real ffprobe/ffmpeg). Only the e-mail delivery is mocked. The worker runs in
 * the same process via `WorkerModule`, so no separate worker process is needed.
 *
 * Needs ffmpeg/ffprobe, which only the `video-worker` container ships:
 *   docker compose exec video-worker npm run test:e2e -- videos-full-flow
 */
type Json = Record<string, unknown>;
const json = (res: request.Response): Json => res.body as Json;

const hasFfmpeg = ['ffmpeg', 'ffprobe'].every(
  (bin) => spawnSync(bin, ['-version']).status === 0,
);
if (!hasFfmpeg) {
  console.warn(
    'videos-full-flow.e2e-spec skipped: ffmpeg/ffprobe not found in this container (run it in video-worker)',
  );
}
// Full flow runs ffmpeg and the worker; allow more time than the default 5s.
jest.setTimeout(60000);

const describeFlow = hasFfmpeg ? describe : describe.skip;

describeFlow('Video full flow (e2e)', () => {
  let app: INestApplication<App>;
  let workerModule: TestingModule;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;

  const originalPublicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;
  const PROCESSING_TIMEOUT_MS = 30_000;
  const sample = readFileSync(join(__dirname, 'fixtures', 'sample.mp4'));

  beforeAll(async () => {
    // Presigned URLs must be fetchable from inside the container.
    process.env.STORAGE_PUBLIC_ENDPOINT = process.env.STORAGE_ENDPOINT;

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);

    // Starts the pg-boss consumer of `video.process`.
    workerModule = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await workerModule.init();
  });

  afterAll(async () => {
    await workerModule.close();
    await app.close();
    if (originalPublicEndpoint === undefined) {
      delete process.env.STORAGE_PUBLIC_ENDPOINT;
    } else {
      process.env.STORAGE_PUBLIC_ENDPOINT = originalPublicEndpoint;
    }
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    await dataSource.query(
      `DELETE FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = 'video.process'`,
    );
  });

  const http = () => request(app.getHttpServer());

  /** Registers with a captured (mocked) confirmation e-mail, confirms and logs in. */
  async function registerConfirmAndLogin(
    email: string,
    password = 'password123',
  ): Promise<string> {
    let token = '';
    const mailService = app.get(MailService);
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        token = t;
        return Promise.resolve();
      });
    await http().post('/auth/register').send({ email, password }).expect(201);
    expect(token).not.toBe('');
    await http().get('/auth/confirm-email').query({ token }).expect(204);
    const res = await http()
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return json(res).access_token as string;
  }

  /** Uploads `data` as a single-part multipart straight to the storage. */
  async function uploadToStorage(
    publicId: string,
    token: string,
    data: Buffer,
  ): Promise<void> {
    const sign = (body: object) =>
      http()
        .post(`/videos/${publicId}/upload/signatures`)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(201);

    const part = await sign({ operation: 'upload_part', part_number: 1 });
    expect(json(part).method).toBe('PUT');
    const put = await fetch(json(part).url as string, {
      method: 'PUT',
      body: new Uint8Array(data),
    });
    expect(put.status).toBe(200);
    const etag = put.headers.get('etag') as string;

    const done = await sign({ operation: 'complete' });
    const complete = await fetch(json(done).url as string, {
      method: 'POST',
      body: `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${etag}</ETag></Part></CompleteMultipartUpload>`,
    });
    expect(complete.status).toBe(200);
  }

  /** Polls the DB (not the HTTP API, to stay clear of the rate limit). */
  async function waitForProcessing(publicId: string): Promise<string> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    let status = '';
    while (Date.now() < deadline) {
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: publicId });
      status = video.processing_status;
      if (status === 'ready' || status === 'failed') return status;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return status;
  }

  describe('Happy path', () => {
    it('takes-a-video-from-registration-to-playback-and-download', async () => {
      // Arrange
      const token = await registerConfirmAndLogin('flow@example.com');
      const auth = { Authorization: `Bearer ${token}` };
      await http().get('/auth/me').set(auth).expect(200);

      // Act — draft + upload to the storage
      const draft = await http()
        .post('/videos')
        .set(auth)
        .send({
          filename: 'sample.mp4',
          content_type: 'video/mp4',
          size_bytes: sample.length,
        })
        .expect(201);
      const publicId = json(draft).public_id as string;
      expect(json(draft)).toMatchObject({
        processing_status: 'pending_upload',
        publication_status: 'draft',
        total_parts: 1,
      });
      await uploadToStorage(publicId, token, sample);

      // Act — completion enqueues the job, the worker consumes it
      const completion = await http()
        .post(`/videos/${publicId}/upload/completion`)
        .set(auth)
        .expect(202);
      expect(json(completion).processing_status).toBe('uploaded');
      const finalStatus = await waitForProcessing(publicId);

      // Assert — processing result and extracted metadata
      expect(finalStatus).toBe('ready');
      const video = await http()
        .get(`/videos/${publicId}`)
        .set(auth)
        .expect(200);
      expect(json(video)).toMatchObject({
        public_id: publicId,
        processing_status: 'ready',
        size_bytes: sample.length,
        duration_seconds: 3,
        width: 320,
        height: 240,
        video_codec: 'h264',
        audio_codec: 'aac',
        container: 'mp4',
        failure_reason: null,
      });
      const thumbnail = await fetch(json(video).thumbnail_url as string);
      expect(thumbnail.status).toBe(200);
      expect((await thumbnail.arrayBuffer()).byteLength).toBeGreaterThan(0);

      // Assert — playback supports Range requests
      const playback = await http()
        .get(`/videos/${publicId}/playback`)
        .set(auth)
        .expect(200);
      const partial = await fetch(json(playback).url as string, {
        headers: { Range: 'bytes=0-99' },
      });
      expect(partial.status).toBe(206);
      expect((await partial.arrayBuffer()).byteLength).toBe(100);

      // Assert — download returns the original file untouched
      const download = await http()
        .get(`/videos/${publicId}/download`)
        .set(auth)
        .expect(200);
      const file = await fetch(json(download).url as string);
      expect(file.status).toBe(200);
      expect(Buffer.from(await file.arrayBuffer()).equals(sample)).toBe(true);
    });
  });

  describe('Guards along the flow', () => {
    it('rejects-unauthenticated-and-unknown-video-requests', async () => {
      const token = await registerConfirmAndLogin('guards@example.com');
      const auth = { Authorization: `Bearer ${token}` };
      const draft = await http()
        .post('/videos')
        .set(auth)
        .send({
          filename: 'sample.mp4',
          content_type: 'video/mp4',
          size_bytes: sample.length,
        })
        .expect(201);
      const publicId = json(draft).public_id as string;

      await http().get(`/videos/${publicId}`).expect(401);
      const missing = await http().get('/videos/doesnotexist').set(auth);
      expect(missing.status).toBe(404);
      expect(json(missing).error).toBe('VIDEO_NOT_FOUND');
    });

    it('rejects-playback-and-download-before-the-video-is-ready', async () => {
      const token = await registerConfirmAndLogin('notready@example.com');
      const auth = { Authorization: `Bearer ${token}` };
      const draft = await http()
        .post('/videos')
        .set(auth)
        .send({
          filename: 'sample.mp4',
          content_type: 'video/mp4',
          size_bytes: sample.length,
        })
        .expect(201);
      const publicId = json(draft).public_id as string;

      for (const path of ['playback', 'download']) {
        const res = await http().get(`/videos/${publicId}/${path}`).set(auth);
        expect(res.status).toBe(409);
        expect(json(res).error).toBe('VIDEO_NOT_READY');
      }
    });
  });
});
