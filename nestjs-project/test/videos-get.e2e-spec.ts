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
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { bodyOf } from '../src/test/response-body';

// Video flows hit storage and the queue; allow more time than the default 5s.
jest.setTimeout(60000);

describe('GET /videos/:publicId (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let otherToken: string;
  let publicId: string;

  const originalPublicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;
  const validBody = {
    filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: 1073741824,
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

  const get = (token: string | null = accessToken) => {
    const req = request(app.getHttpServer()).get(`/videos/${publicId}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  };

  describe('Read video state', () => {
    it('returns-draft-without-thumbnail', async () => {
      const res = await get().expect(200);

      expect(bodyOf(res).processing_status).toBe('pending_upload');
      expect(bodyOf(res).publication_status).toBe('draft');
      expect(typeof bodyOf(res).size_bytes).toBe('number');
      expect(bodyOf(res).thumbnail_url).toBeNull();
    });

    it('returns-metadata-and-thumbnail-after-processing', async () => {
      const [{ id }] = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM videos WHERE public_id = $1`,
        [publicId],
      );
      const key = `videos/${id}/thumbnail.jpg`;
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
      await app.get(StorageService).putObject(key, jpeg, 'image/jpeg');
      await dataSource.query(
        `UPDATE videos SET processing_status = 'ready', duration_seconds = 3.021, thumbnail_key = $2 WHERE id = $1`,
        [id, key],
      );

      const res = await get().expect(200);

      expect(bodyOf(res).duration_seconds).toBeCloseTo(3.021, 3);
      const thumb = await fetch(bodyOf(res).thumbnail_url as string);
      expect(thumb.status).toBe(200);
      expect(Buffer.from(await thumb.arrayBuffer())).toEqual(jpeg);
    });
  });

  describe('Ownership and authentication', () => {
    it('hides-video-of-another-user', async () => {
      const res = await get(otherToken).expect(404);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
    });

    it('rejects-anonymous-request', async () => {
      await get(null).expect(401);
    });
  });
});
