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
import { sourceKey } from '../src/storage/storage-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { bodyOf } from '../src/test/response-body';

// Video flows hit storage and the queue; allow more time than the default 5s.
jest.setTimeout(60000);

describe('GET /videos/:publicId/download (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let otherToken: string;
  let readyPublicId: string;
  let uploadedPublicId: string;

  const originalPublicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;
  const validBody = {
    filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: 4096,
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
    accessToken = await registerConfirmAndLogin('uploader@example.com');
    otherToken = await registerConfirmAndLogin('other@example.com');

    readyPublicId = await createDraft();
    uploadedPublicId = await createDraft();
    const [{ id }] = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM videos WHERE public_id = $1`,
      [readyPublicId],
    );
    await app
      .get(StorageService)
      .putObject(sourceKey(id), Buffer.alloc(4096, 1), 'video/mp4');
    await dataSource.query(
      `UPDATE videos SET processing_status = 'ready' WHERE id = $1`,
      [id],
    );
    await dataSource.query(
      `UPDATE videos SET processing_status = 'uploaded' WHERE public_id = $1`,
      [uploadedPublicId],
    );
  });

  async function createDraft(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(validBody)
      .expect(201);
    return bodyOf(res).public_id;
  }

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

  const download = (publicId: string, token: string = accessToken) =>
    request(app.getHttpServer())
      .get(`/videos/${publicId}/download`)
      .set('Authorization', `Bearer ${token}`);

  describe('Issue download URL', () => {
    it('returns-presigned-url', async () => {
      const res = await download(readyPublicId).expect(200);

      expect(typeof bodyOf(res).url).toBe('string');
      expect(typeof bodyOf(res).expires_at).toBe('string');
    });

    it('url-forces-attachment-with-original-filename', async () => {
      const res = await download(readyPublicId).expect(200);

      const file = await fetch(bodyOf(res).url);

      expect(file.status).toBe(200);
      const disposition = file.headers.get('content-disposition') ?? '';
      expect(disposition.startsWith('attachment')).toBe(true);
      expect(disposition).toContain('aula.mp4');
    });
  });

  describe('State and ownership', () => {
    it('rejects-video-not-ready', async () => {
      const res = await download(uploadedPublicId).expect(409);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_READY');
    });

    it('hides-video-of-another-user', async () => {
      const res = await download(readyPublicId, otherToken).expect(404);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
    });
  });
});
