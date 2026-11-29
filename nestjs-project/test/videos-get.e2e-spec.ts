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
import { Channel } from '../src/channels/entities/channel.entity';
import { User } from '../src/users/entities/user.entity';
import { VideoStatus } from '../src/videos/video-status.enum';

const PASSWORD = 'password123';

interface AuthedUser {
  email: string;
  token: string;
}

interface VideoBody {
  publicId?: string;
  status?: string;
  durationSeconds?: number | null;
  metadata?: Record<string, unknown> | null;
  thumbnailUrl?: string | null;
  error?: string;
  statusCode?: number;
}

describe('GET /videos/:publicId (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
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
    const email = `get_video_${userCounter}@example.com`;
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

  async function createVideo(
    owner: AuthedUser,
    overrides: Partial<Video>,
  ): Promise<Video> {
    const user = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email: owner.email });
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.id });
    counter += 1;
    const publicId = `getv${String(counter).padStart(7, '0')}`;
    return videoRepository.save(
      videoRepository.create({
        public_id: publicId,
        owner_id: channel.id,
        status: VideoStatus.PROCESSING,
        storage_key: `videos/${publicId}/original`,
        declared_size_bytes: 1024,
        ...overrides,
      }),
    );
  }

  it('returns the state of an owned ready video with a thumbnail URL', async () => {
    const owner = await loginAsConfirmedUser();
    const thumbnailKey = 'videos/getv-thumb/thumbnail.jpg';
    await storage.putObject(thumbnailKey, Buffer.from('jpeg'), 'image/jpeg');
    const video = await createVideo(owner, {
      status: VideoStatus.READY,
      duration_seconds: 12.5,
      metadata: { streams: [{ codec_type: 'video' }] },
      thumbnail_key: thumbnailKey,
    });

    const res = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    const body = res.body as VideoBody;
    expect(body.publicId).toBe(video.public_id);
    expect(body.status).toBe('ready');
    expect(body.durationSeconds).toBe(12.5);
    expect(body.metadata).toEqual({ streams: [{ codec_type: 'video' }] });
    expect(typeof body.thumbnailUrl).toBe('string');
    expect(body.thumbnailUrl).toContain(thumbnailKey);
  });

  it('returns null duration, metadata and thumbnail while the video is processing', async () => {
    const owner = await loginAsConfirmedUser();
    const video = await createVideo(owner, { status: VideoStatus.PROCESSING });

    const res = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    const body = res.body as VideoBody;
    expect(body.status).toBe('processing');
    expect(body.durationSeconds).toBeNull();
    expect(body.metadata).toBeNull();
    expect(body.thumbnailUrl).toBeNull();
  });

  it('returns 404 VIDEO_NOT_FOUND for a video owned by another user or missing', async () => {
    const owner = await loginAsConfirmedUser();
    const other = await loginAsConfirmedUser();
    const video = await createVideo(owner, {});

    const foreign = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}`)
      .set('Authorization', `Bearer ${other.token}`);
    const missing = await request(app.getHttpServer())
      .get('/videos/does-not-exist')
      .set('Authorization', `Bearer ${owner.token}`);

    expect(foreign.status).toBe(404);
    expect((foreign.body as VideoBody).error).toBe('VIDEO_NOT_FOUND');
    expect(missing.status).toBe(404);
    expect((missing.body as VideoBody).error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 401 when no access token is sent', async () => {
    const res = await request(app.getHttpServer()).get('/videos/any-id');

    expect(res.status).toBe(401);
  });
});
