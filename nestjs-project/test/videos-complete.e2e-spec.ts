import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { ConfigType } from '@nestjs/config';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { VIDEO_PROCESSING_QUEUE } from '../src/queue/queue.constants';
import storageConfig from '../src/config/storage.config';
import { StorageService } from '../src/storage/storage.service';
import { requestPresigned } from '../src/test/presigned-request';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';

// One part is enough for a 5 MiB object: the last part of a multipart upload
// may be smaller than the 5 MiB minimum.
const ONE_PART_SIZE_BYTES = 5 * 1024 * 1024;
const PASSWORD = 'password123';

interface CompleteBody {
  publicId?: string;
  status?: string;
  error?: string;
  statusCode?: number;
}

describe('POST /videos/:publicId/complete (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let storageEndpoint: string;
  let queue: Queue;
  let throttlerStorage: ThrottlerStorageService;
  let userCounter = 0;

  beforeAll(async () => {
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
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
    storageEndpoint = app.get<ConfigType<typeof storageConfig>>(
      storageConfig.KEY,
    ).endpoint;
    queue = moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    // Abort any multipart upload these tests opened and did not complete.
    const pending = await storage.listMultipartUploads('videos/');
    for (const upload of pending) {
      await storage.abortMultipartUpload(upload.key, upload.uploadId);
    }
    await queue.drain();
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await queue.drain();
    throttlerStorage.storage.clear();
    // @nestjs/throttler 6.8 keeps per-hit timestamps in a private `hitExpirations`
    // map that `storage.clear()` does not reset, so stale hits keep returning 429.
    (
      throttlerStorage as unknown as { hitExpirations: Map<string, unknown> }
    ).hitExpirations.clear();
  });

  async function captureConfirmationToken(email: string): Promise<string> {
    const authService = app.get(AuthService);
    const mailServiceInstance = (
      authService as unknown as { mailService: MailService }
    ).mailService;
    let capturedToken = '';
    jest
      .spyOn(mailServiceInstance, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        capturedToken = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: PASSWORD });
    return capturedToken;
  }

  async function loginAsConfirmedUser(): Promise<string> {
    userCounter += 1;
    const email = `completer_${userCounter}@example.com`;
    const token = await captureConfirmationToken(email);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD });
    return (res.body as { access_token: string }).access_token;
  }

  /** Starts an upload of `sizeBytes` and returns its public id. */
  async function startUpload(
    accessToken: string,
    sizeBytes: number,
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ sizeBytes, contentType: 'video/mp4' });
    return (res.body as { publicId: string }).publicId;
  }

  /** Requests the presigned URL for part 1, sends `body` to the storage and returns its etag. */
  async function uploadPartOne(
    accessToken: string,
    publicId: string,
    body: Buffer,
  ): Promise<string> {
    const urls = await request(app.getHttpServer())
      .post(`/videos/${publicId}/part-urls`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ partNumbers: [1] });
    const url = (urls.body as { parts: { url: string }[] }).parts[0].url;
    const put = await requestPresigned(url, storageEndpoint, 'PUT', {}, body);
    expect(put.status).toBe(200);
    return put.headers.etag as string;
  }

  it('completes the upload, returns 202 and queues video.process', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken, ONE_PART_SIZE_BYTES);
    const etag = await uploadPartOne(
      accessToken,
      publicId,
      Buffer.alloc(ONE_PART_SIZE_BYTES),
    );

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ parts: [{ partNumber: 1, etag }] });

    expect(res.status).toBe(202);
    const body = res.body as CompleteBody;
    expect(body.publicId).toBe(publicId);
    expect(body.status).toBe('uploaded');

    const row = await videoRepository.findOneByOrFail({ public_id: publicId });
    const jobs = await queue.getWaiting();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe('video.process');
    expect(jobs[0].data).toEqual({ videoId: row.id });
  });

  it('marks the video failed with UPLOAD_SIZE_MISMATCH when the stored size differs', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken, ONE_PART_SIZE_BYTES);
    const etag = await uploadPartOne(
      accessToken,
      publicId,
      Buffer.alloc(1024 * 1024),
    );

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ parts: [{ partNumber: 1, etag }] });

    expect(res.status).toBe(422);
    expect((res.body as CompleteBody).error).toBe('UPLOAD_SIZE_MISMATCH');
    const row = await videoRepository.findOneByOrFail({ public_id: publicId });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toBe('UPLOAD_SIZE_MISMATCH');
    expect(await queue.getWaiting()).toHaveLength(0);
  });

  it('returns 404 VIDEO_NOT_FOUND for a video owned by another user or missing', async () => {
    const ownerToken = await loginAsConfirmedUser();
    const otherToken = await loginAsConfirmedUser();
    const publicId = await startUpload(ownerToken, ONE_PART_SIZE_BYTES);
    const parts = [{ partNumber: 1, etag: '"abc"' }];

    const foreign = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ parts });
    const missing = await request(app.getHttpServer())
      .post('/videos/does-not-exist/complete')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ parts });

    expect(foreign.status).toBe(404);
    expect((foreign.body as CompleteBody).error).toBe('VIDEO_NOT_FOUND');
    expect(missing.status).toBe(404);
    expect((missing.body as CompleteBody).error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 409 INVALID_VIDEO_STATE when the upload was already completed', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken, ONE_PART_SIZE_BYTES);
    const etag = await uploadPartOne(
      accessToken,
      publicId,
      Buffer.alloc(ONE_PART_SIZE_BYTES),
    );
    const parts = [{ partNumber: 1, etag }];
    const auth = `Bearer ${accessToken}`;

    const first = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', auth)
      .send({ parts });
    const second = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', auth)
      .send({ parts });

    expect(first.status).toBe(202);
    expect(second.status).toBe(409);
    expect((second.body as CompleteBody).error).toBe('INVALID_VIDEO_STATE');
  });

  it('returns 400 for an empty parts list or a part without etag', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken, ONE_PART_SIZE_BYTES);
    const auth = `Bearer ${accessToken}`;

    const empty = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', auth)
      .send({ parts: [] });
    const noEtag = await request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', auth)
      .send({ parts: [{ partNumber: 1 }] });

    expect(empty.status).toBe(400);
    expect(noEtag.status).toBe(400);
  });

  it('returns 401 when no access token is sent', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos/any-id/complete')
      .send({ parts: [{ partNumber: 1, etag: '"abc"' }] });

    expect(res.status).toBe(401);
  });
});
