import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';

// 40 MiB with 16 MiB parts gives 3 parts.
const THREE_PART_SIZE_BYTES = 40 * 1024 * 1024;
const PASSWORD = 'password123';

interface PartUrlsBody {
  parts?: { partNumber: number; url: string }[];
  publicId?: string;
  error?: string;
  statusCode?: number;
}

describe('POST /videos/:publicId/part-urls (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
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
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    // Abort the multipart uploads these tests opened and did not complete.
    const pending = await storage.listMultipartUploads('videos/');
    for (const upload of pending) {
      await storage.abortMultipartUpload(upload.key, upload.uploadId);
    }
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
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
    const email = `part_urls_${userCounter}@example.com`;
    const token = await captureConfirmationToken(email);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD });
    return (res.body as { access_token: string }).access_token;
  }

  async function startUpload(accessToken: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ sizeBytes: THREE_PART_SIZE_BYTES, contentType: 'video/mp4' });
    return (res.body as { publicId: string }).publicId;
  }

  it('returns a presigned URL for each requested part of an owned uploading video', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken);

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/part-urls`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ partNumbers: [1, 2] });

    expect(res.status).toBe(200);
    const body = res.body as PartUrlsBody;
    expect(body.parts).toHaveLength(2);
    expect(body.parts?.map((p) => p.partNumber)).toEqual([1, 2]);
    for (const part of body.parts ?? []) {
      expect(typeof part.url).toBe('string');
      expect(part.url).toContain('partNumber=');
    }
  });

  it('returns 404 VIDEO_NOT_FOUND for a video owned by another user or missing', async () => {
    const ownerToken = await loginAsConfirmedUser();
    const otherToken = await loginAsConfirmedUser();
    const publicId = await startUpload(ownerToken);

    const foreign = await request(app.getHttpServer())
      .post(`/videos/${publicId}/part-urls`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ partNumbers: [1] });
    const missing = await request(app.getHttpServer())
      .post('/videos/does-not-exist/part-urls')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ partNumbers: [1] });

    expect(foreign.status).toBe(404);
    expect((foreign.body as PartUrlsBody).error).toBe('VIDEO_NOT_FOUND');
    expect(missing.status).toBe(404);
    expect((missing.body as PartUrlsBody).error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 409 INVALID_VIDEO_STATE when the video is no longer uploading', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken);
    await videoRepository.update(
      { public_id: publicId },
      { status: VideoStatus.UPLOADED },
    );

    const res = await request(app.getHttpServer())
      .post(`/videos/${publicId}/part-urls`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ partNumbers: [1] });

    expect(res.status).toBe(409);
    expect((res.body as PartUrlsBody).error).toBe('INVALID_VIDEO_STATE');
  });

  it('returns 400 for a missing body or part numbers outside 1..partCount', async () => {
    const accessToken = await loginAsConfirmedUser();
    const publicId = await startUpload(accessToken);
    const auth = `Bearer ${accessToken}`;

    const missing = await request(app.getHttpServer())
      .post(`/videos/${publicId}/part-urls`)
      .set('Authorization', auth)
      .send({});
    const outOfRange = await request(app.getHttpServer())
      .post(`/videos/${publicId}/part-urls`)
      .set('Authorization', auth)
      .send({ partNumbers: [4] });

    expect(missing.status).toBe(400);
    expect(outOfRange.status).toBe(400);
    expect((outOfRange.body as PartUrlsBody).error).toBe('INVALID_PART_NUMBER');
  });

  it('returns 401 when no access token is sent', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos/any-id/part-urls')
      .send({ partNumbers: [1] });

    expect(res.status).toBe(401);
  });
});
