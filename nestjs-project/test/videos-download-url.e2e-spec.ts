import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { ConfigType } from '@nestjs/config';
import { AppModule } from '../src/app.module';
import storageConfig from '../src/config/storage.config';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { requestPresigned } from '../src/test/presigned-request';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { User } from '../src/users/entities/user.entity';
import { VideoStatus } from '../src/videos/video-status.enum';

const PASSWORD = 'password123';

interface AuthedUser {
  email: string;
  token: string;
}

interface UrlBody {
  url?: string;
  expiresInSeconds?: number;
  error?: string;
  statusCode?: number;
}

describe('GET /videos/:publicId/download-url (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let storageEndpoint: string;
  let throttlerStorage: ThrottlerStorageService;
  let userCounter = 0;
  let counter = 0;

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

  async function loginAsConfirmedUser(): Promise<AuthedUser> {
    userCounter += 1;
    const email = `download_url_${userCounter}@example.com`;
    const token = await captureConfirmationToken(email);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD });
    return {
      email,
      token: (res.body as { access_token: string }).access_token,
    };
  }

  const CONTENT = Buffer.from('0123456789'.repeat(20));

  async function createVideo(
    owner: AuthedUser,
    status: VideoStatus,
    originalFilename: string | null = null,
  ): Promise<Video> {
    const user = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email: owner.email });
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.id });
    counter += 1;
    const publicId = `dwnl${String(counter).padStart(7, '0')}`;
    const storageKey = `videos/${publicId}/original`;
    await storage.putObject(storageKey, CONTENT, 'video/mp4');
    return videoRepository.save(
      videoRepository.create({
        public_id: publicId,
        owner_id: channel.id,
        status,
        storage_key: storageKey,
        declared_size_bytes: CONTENT.length,
        original_filename: originalFilename,
      }),
    );
  }

  it('returns a URL that the storage answers as an attachment', async () => {
    const owner = await loginAsConfirmedUser();
    const video = await createVideo(owner, VideoStatus.READY, 'holiday.mp4');

    const res = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}/download-url`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    const body = res.body as UrlBody;
    expect(typeof body.url).toBe('string');
    expect(body.expiresInSeconds).toEqual(expect.any(Number));

    const downloaded = await requestPresigned(
      body.url!,
      storageEndpoint,
      'GET',
    );
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers['content-disposition']).toMatch(
      new RegExp(`^attachment; filename="holiday-${video.public_id}\\.mp4"`),
    );
    expect(downloaded.body.equals(CONTENT)).toBe(true);
  });

  it('returns 409 VIDEO_NOT_READY when the video is not ready', async () => {
    const owner = await loginAsConfirmedUser();
    const video = await createVideo(owner, VideoStatus.PROCESSING);

    const res = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}/download-url`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(409);
    expect((res.body as UrlBody).error).toBe('VIDEO_NOT_READY');
  });

  it('returns 404 VIDEO_NOT_FOUND for a video owned by another user or missing', async () => {
    const owner = await loginAsConfirmedUser();
    const other = await loginAsConfirmedUser();
    const video = await createVideo(owner, VideoStatus.READY);

    const foreign = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}/download-url`)
      .set('Authorization', `Bearer ${other.token}`);
    const missing = await request(app.getHttpServer())
      .get('/videos/does-not-exist/download-url')
      .set('Authorization', `Bearer ${owner.token}`);

    expect(foreign.status).toBe(404);
    expect((foreign.body as UrlBody).error).toBe('VIDEO_NOT_FOUND');
    expect(missing.status).toBe(404);
    expect((missing.body as UrlBody).error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 401 when no access token is sent', async () => {
    const res = await request(app.getHttpServer()).get(
      '/videos/any-id/download-url',
    );

    expect(res.status).toBe(401);
  });
});
