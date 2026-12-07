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

describe('POST /videos/:publicId/upload/signatures (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let otherToken: string;
  let publicId: string;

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

  const sign = (body: object, token: string = accessToken) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/signatures`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  describe('Sign upload operations', () => {
    it('signs-upload-part', async () => {
      const res = await sign({
        operation: 'upload_part',
        part_number: 1,
      }).expect(201);

      expect(bodyOf(res).url).toEqual(expect.any(String));
      expect(bodyOf(res).method).toBe('PUT');
      expect(new Date(bodyOf(res).expires_at).getTime()).toBeGreaterThan(
        Date.now(),
      );
    });

    it('is-not-blocked-by-the-auth-rate-limit', async () => {
      for (let call = 0; call < 20; call++) {
        await sign({ operation: 'upload_part', part_number: 1 }).expect(201);
      }
    });

    it('rejects-upload-part-without-part-number', async () => {
      await sign({ operation: 'upload_part' }).expect(400);
    });

    it('rejects-part-number-above-total-parts', async () => {
      await sign({ operation: 'upload_part', part_number: 17 }).expect(400);
    });
  });

  describe('Ownership and state', () => {
    it('hides-video-of-another-user', async () => {
      const res = await sign({ operation: 'list_parts' }, otherToken).expect(
        404,
      );

      expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
    });

    it('rejects-signature-after-upload-started-processing', async () => {
      await dataSource.query(
        `UPDATE videos SET processing_status = 'uploaded' WHERE public_id = $1`,
        [publicId],
      );

      const res = await sign({ operation: 'list_parts' }).expect(409);

      expect(bodyOf(res).error).toBe('INVALID_UPLOAD_STATE');
    });
  });
});
