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

const TEN_GIGABYTES_PLUS_ONE = 10 * 1024 * 1024 * 1024 + 1;
const PASSWORD = 'password123';

interface InitBody {
  publicId?: string;
  status?: string;
  partSizeBytes?: number;
  partCount?: number;
  error?: string;
  statusCode?: number;
}

describe('POST /videos (e2e)', () => {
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
    const email = `uploader_${userCounter}@example.com`;
    const token = await captureConfirmationToken(email);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD });
    return (res.body as { access_token: string }).access_token;
  }

  it('starts the upload, stores the draft and returns 201 with the multipart layout', async () => {
    const accessToken = await loginAsConfirmedUser();

    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        sizeBytes: 5242880,
        contentType: 'video/mp4',
        fileName: 'holiday.mp4',
      });

    expect(res.status).toBe(201);
    const body = res.body as InitBody;
    expect(typeof body.publicId).toBe('string');
    expect(body.status).toBe('uploading');
    expect(body.partSizeBytes).toEqual(expect.any(Number));
    expect(body.partCount).toEqual(expect.any(Number));

    const row = await videoRepository.findOneBy({ public_id: body.publicId });
    expect(row).not.toBeNull();
    expect(row?.declared_size_bytes).toBe(5242880);
    expect(row?.original_filename).toBe('holiday.mp4');
  });

  it('rejects a declared size above 10GB with UPLOAD_SIZE_EXCEEDED and creates no video', async () => {
    const accessToken = await loginAsConfirmedUser();

    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ sizeBytes: TEN_GIGABYTES_PLUS_ONE, contentType: 'video/mp4' });

    expect(res.status).toBe(400);
    expect((res.body as InitBody).error).toBe('UPLOAD_SIZE_EXCEEDED');
    expect(await videoRepository.count()).toBe(0);
  });

  it('rejects an invalid body with a 400 validation error', async () => {
    const accessToken = await loginAsConfirmedUser();
    const auth = `Bearer ${accessToken}`;

    const missingSize = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', auth)
      .send({ contentType: 'video/mp4' });
    const negativeSize = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', auth)
      .send({ sizeBytes: -1, contentType: 'video/mp4' });

    expect(missingSize.status).toBe(400);
    expect(negativeSize.status).toBe(400);
  });

  it('returns 401 when no access token is sent', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .send({ sizeBytes: 5242880, contentType: 'video/mp4' });

    expect(res.status).toBe(401);
  });
});
