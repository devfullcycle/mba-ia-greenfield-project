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

// Video flows hit storage and the queue; allow more time than the default 5s.
jest.setTimeout(60000);

describe('POST /videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;

  const validBody = {
    filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: 1073741824,
  };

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
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    accessToken = await registerConfirmAndLogin('uploader@example.com');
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

  const post = (body: object, token: string | null = accessToken) => {
    const req = request(app.getHttpServer()).post('/videos');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };

  describe('Create draft and start multipart', () => {
    it('creates-draft-with-part-plan', async () => {
      const res = await post(validBody).expect(201);

      expect(bodyOf(res).public_id).toHaveLength(11);
      expect(bodyOf(res).processing_status).toBe('pending_upload');
      expect(bodyOf(res).publication_status).toBe('draft');
      expect(bodyOf(res).part_size_bytes).toBe(67108864);
      expect(bodyOf(res).total_parts).toBe(16);
      const rows = await dataSource.query<
        { upload_id: string; channel_id: string }[]
      >(
        `SELECT v.upload_id, v.channel_id, c.user_id FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.public_id = $1`,
        [bodyOf(res).public_id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].upload_id).toEqual(expect.any(String));
      expect(rows[0].channel_id).toBeDefined();
    });

    it('rejects-file-above-10-gib', async () => {
      const res = await post({ ...validBody, size_bytes: 10737418241 }).expect(
        413,
      );

      expect(bodyOf(res).error).toBe('VIDEO_TOO_LARGE');
      expect(await dataSource.query('SELECT 1 FROM videos')).toHaveLength(0);
    });

    it('rejects-unsupported-content-type', async () => {
      const res = await post({
        ...validBody,
        content_type: 'video/avi',
      }).expect(415);

      expect(bodyOf(res).error).toBe('UNSUPPORTED_VIDEO_FORMAT');
    });
  });

  describe('Authentication and validation', () => {
    it('rejects-anonymous-request', async () => {
      await post(validBody, null).expect(401);
    });

    it('rejects-missing-size-bytes', async () => {
      const body = {
        filename: validBody.filename,
        content_type: validBody.content_type,
      };

      await post(body).expect(400);
    });
  });
});
