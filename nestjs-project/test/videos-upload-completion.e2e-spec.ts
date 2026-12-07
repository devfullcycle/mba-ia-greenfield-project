import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { bodyOf } from '../src/test/response-body';
import { TEST_QUEUE_SCHEMA } from '../src/test/queue-schema';

// Video flows hit storage and the queue; allow more time than the default 5s.
jest.setTimeout(60000);

describe('POST /videos/:publicId/upload/completion (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let otherToken: string;
  let publicId: string;

  const SIZE = 1024;
  const originalPublicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;
  const validBody = {
    filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: SIZE,
  };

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
  });

  afterAll(async () => {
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
    accessToken = await registerConfirmAndLogin('uploader@example.com');
    otherToken = await registerConfirmAndLogin('other@example.com');
    const draft = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(validBody)
      .expect(201);
    publicId = bodyOf(draft).public_id;
  });

  async function registerConfirmAndLogin(
    email: string,
    password = 'password123',
  ): Promise<string> {
    let token = '';
    const mailService = app.get(AuthService)['mailService'];
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        token = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password });
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password });
    return bodyOf(res).access_token;
  }

  const sign = async (body: object, token: string = accessToken) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/signatures`)
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(201);

  const complete = (token: string = accessToken) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/completion`)
      .set('Authorization', `Bearer ${token}`);

  /** Uploads a single part of `size` bytes and completes the multipart in the storage. */
  async function uploadObject(size: number): Promise<void> {
    const part = await sign({ operation: 'upload_part', part_number: 1 });
    const put = await fetch(bodyOf(part).url, {
      method: 'PUT',
      body: new Uint8Array(size),
    });
    expect(put.status).toBe(200);
    const etag = put.headers.get('etag') as string;

    const done = await sign({ operation: 'complete' });
    const res = await fetch(bodyOf(done).url, {
      method: 'POST',
      body: `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${etag}</ETag></Part></CompleteMultipartUpload>`,
    });
    expect(res.status).toBe(200);
  }

  const jobs = (): Promise<{ data: { videoId: string } }[]> =>
    dataSource.query(
      `SELECT data FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = 'video.process'`,
    );

  const videoRow = async (): Promise<{
    id: string;
    processing_status: string;
  }> =>
    (
      await dataSource.query<{ id: string; processing_status: string }[]>(
        `SELECT id, processing_status FROM videos WHERE public_id = $1`,
        [publicId],
      )
    )[0];

  describe('Complete upload', () => {
    it('completes-upload-and-enqueues-job', async () => {
      await uploadObject(SIZE);

      const res = await complete().expect(202);

      expect(bodyOf(res).processing_status).toBe('uploaded');
      const video = await videoRow();
      const queued = await jobs();
      expect(queued).toHaveLength(1);
      expect(queued[0].data).toEqual({ videoId: video.id });
    });

    it('rejects-completion-without-object', async () => {
      const res = await complete().expect(409);

      expect(bodyOf(res).error).toBe('UPLOAD_NOT_COMPLETE');
      expect((await videoRow()).processing_status).toBe('pending_upload');
      expect(await jobs()).toHaveLength(0);
    });

    it('rejects-completion-with-size-mismatch', async () => {
      await uploadObject(SIZE - 1);

      const res = await complete().expect(409);

      expect(bodyOf(res).error).toBe('UPLOAD_NOT_COMPLETE');
    });
  });

  describe('State and ownership', () => {
    it('rejects-second-completion', async () => {
      await uploadObject(SIZE);
      await complete().expect(202);

      const res = await complete().expect(409);

      expect(bodyOf(res).error).toBe('INVALID_UPLOAD_STATE');
      expect(await jobs()).toHaveLength(1);
    });

    it('hides-video-of-another-user', async () => {
      const res = await complete(otherToken).expect(404);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
    });
  });
});
