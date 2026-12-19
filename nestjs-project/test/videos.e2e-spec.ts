import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import queueConfig from '../src/config/queue.config';
import storageConfig from '../src/config/storage.config';
import videoConfig from '../src/config/video.config';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { putPart, testStorageConfig } from '../src/test/storage-test.helpers';
import {
  TEST_PART_SIZE,
  TEST_QUEUE_PREFIX,
  testVideoConfig,
} from '../src/test/video-test.helpers';
import { Video } from '../src/videos/entities/video.entity';
import {
  VIDEO_PROCESSING_QUEUE,
  videoProcessingJobId,
} from '../src/videos/video-processing.queue';
import { VideoStatus } from '../src/videos/video-status.enum';
import { MAX_VIDEO_SIZE_BYTES } from '../src/videos/videos.constants';
import { body, registerConfirmAndLogin } from './video-e2e.helpers';

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let throttlerStorage: ThrottlerStorageService;
  const keysToDelete: string[] = [];

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(testStorageConfig())
      .overrideProvider(videoConfig.KEY)
      .useValue(testVideoConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: TEST_QUEUE_PREFIX })
      .compile();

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
    storage = moduleFixture.get(StorageService);
    queue = moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await Promise.all(
      keysToDelete.map((k) => storage.deleteObject(k).catch(() => undefined)),
    );
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    throttlerStorage.storage.clear();
  });

  function createVideo(token: string, overrides: Record<string, unknown> = {}) {
    return request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Minha viagem',
        file_name: 'viagem.mp4',
        file_size: TEST_PART_SIZE + 1024,
        content_type: 'video/mp4',
        ...overrides,
      });
  }

  async function uploadAll(
    parts: { part_number: number; url: string }[],
    fileSize: number,
  ) {
    const uploaded: { part_number: number; etag: string }[] = [];
    for (const part of parts) {
      const start = (part.part_number - 1) * TEST_PART_SIZE;
      const size = Math.min(TEST_PART_SIZE, fileSize - start);
      uploaded.push({
        part_number: part.part_number,
        etag: await putPart(part.url, Buffer.alloc(size, part.part_number)),
      });
    }
    return uploaded;
  }

  async function makeReadyVideo(token: string) {
    const created = await createVideo(token, { file_size: 4096 }).expect(201);
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ slug: body(created).slug });
    keysToDelete.push(video.storage_key);
    await storage.abortMultipartUpload(video.storage_key, video.upload_id!);
    await storage.putObject(
      video.storage_key,
      Buffer.alloc(4096, 7),
      'video/mp4',
    );
    await dataSource.getRepository(Video).update(video.id, {
      status: VideoStatus.READY,
      upload_id: null,
      duration_seconds: 3,
      processed_at: new Date(),
    });
    return video;
  }

  describe('POST /videos', () => {
    it('returns 201 with the draft video and one presigned URL per part', async () => {
      const token = await registerConfirmAndLogin(app, 'creator@example.com');
      const fileSize = TEST_PART_SIZE * 2 + 10;

      const res = await createVideo(token, { file_size: fileSize }).expect(201);

      expect(body(res).slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(body(res).url).toContain(`/videos/${body(res).slug}`);
      expect(body(res).status).toBe(VideoStatus.DRAFT);
      expect(body(res).size_bytes).toBe(fileSize);
      expect(body(res).channel.nickname).toBeDefined();
      expect(body(res).upload.part_size).toBe(TEST_PART_SIZE);
      expect(body(res).upload.part_count).toBe(3);
      expect(body(res).upload.parts).toHaveLength(3);
      expect(body(res)).not.toHaveProperty('storage_key');
      expect(body(res)).not.toHaveProperty('upload_id');
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ slug: body(res).slug });
      keysToDelete.push(video.storage_key);
      await storage.abortMultipartUpload(video.storage_key, video.upload_id!);
    });

    it('accepts a 10 GiB file and plans every part without touching the bytes', async () => {
      const token = await registerConfirmAndLogin(app, 'big@example.com');

      const res = await createVideo(token, {
        file_size: MAX_VIDEO_SIZE_BYTES,
      }).expect(201);

      expect(body(res).upload.part_count).toBe(
        Math.ceil(MAX_VIDEO_SIZE_BYTES / TEST_PART_SIZE),
      );
      expect(body(res).upload.parts).toHaveLength(body(res).upload.part_count);
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ slug: body(res).slug });
      await storage.abortMultipartUpload(video.storage_key, video.upload_id!);
    });

    it('returns 400 VALIDATION_ERROR for a file larger than 10 GiB', async () => {
      const token = await registerConfirmAndLogin(app, 'toobig@example.com');
      const res = await createVideo(token, {
        file_size: MAX_VIDEO_SIZE_BYTES + 1,
      }).expect(400);
      expect(body(res).error).toBe('VALIDATION_ERROR');
    });

    it('returns 400 VALIDATION_ERROR for an unsupported content type', async () => {
      const token = await registerConfirmAndLogin(app, 'type@example.com');
      const res = await createVideo(token, {
        content_type: 'image/png',
      }).expect(400);
      expect(body(res).error).toBe('VALIDATION_ERROR');
    });

    it('returns 401 without a token', async () => {
      await request(app.getHttpServer())
        .post('/videos')
        .send({
          title: 'x',
          file_name: 'x.mp4',
          file_size: 10,
          content_type: 'video/mp4',
        })
        .expect(401);
    });
  });

  describe('upload flow', () => {
    it('resumes an interrupted upload and completes it, enqueuing one job', async () => {
      const token = await registerConfirmAndLogin(app, 'flow@example.com');
      const fileSize = TEST_PART_SIZE + 1024;
      const created = await createVideo(token, { file_size: fileSize }).expect(
        201,
      );
      const slug = body(created).slug;
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ slug });
      keysToDelete.push(video.storage_key);

      const [first] = await uploadAll(
        [body(created).upload.parts[0]],
        fileSize,
      );

      const status = await request(app.getHttpServer())
        .get(`/videos/${slug}/upload`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(body(status).uploaded_parts).toEqual([
        expect.objectContaining({ part_number: 1, size: TEST_PART_SIZE }),
      ]);
      expect(body(status).parts.map((p) => p.part_number)).toEqual([2]);

      const [second] = await uploadAll(body(status).parts, fileSize);

      const completed = await request(app.getHttpServer())
        .post(`/videos/${slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [first, second] })
        .expect(202);
      expect(body(completed).status).toBe(VideoStatus.PROCESSING);
      expect(await storage.getObjectSize(video.storage_key)).toBe(fileSize);

      // Retry is idempotent: same status, still one job.
      await request(app.getHttpServer())
        .post(`/videos/${slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [first, second] })
        .expect(202);
      const job = await queue.getJob(videoProcessingJobId(video.id));
      expect(job?.data).toEqual({ videoId: video.id });
      expect(await queue.getJobCountByTypes('waiting', 'delayed')).toBe(1);
    });

    it('returns 404 VIDEO_NOT_FOUND on upload status for a non-owner', async () => {
      const owner = await registerConfirmAndLogin(app, 'owner1@example.com');
      const other = await registerConfirmAndLogin(app, 'other1@example.com');
      const created = await createVideo(owner).expect(201);

      const res = await request(app.getHttpServer())
        .get(`/videos/${body(created).slug}/upload`)
        .set('Authorization', `Bearer ${other}`)
        .expect(404);
      expect(body(res).error).toBe('VIDEO_NOT_FOUND');
    });

    it('returns 400 INVALID_UPLOAD_PARTS for an unknown ETag and keeps the draft', async () => {
      const token = await registerConfirmAndLogin(app, 'etag@example.com');
      const created = await createVideo(token, { file_size: 1024 }).expect(201);
      await uploadAll(body(created).upload.parts, 1024);

      const res = await request(app.getHttpServer())
        .post(`/videos/${body(created).slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ part_number: 1, etag: '"deadbeef"' }] })
        .expect(400);
      expect(body(res).error).toBe('INVALID_UPLOAD_PARTS');
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ slug: body(created).slug });
      expect(video.status).toBe(VideoStatus.DRAFT);
      await storage.abortMultipartUpload(video.storage_key, video.upload_id!);
    });

    it('returns 409 VIDEO_UPLOAD_NOT_IN_PROGRESS when completing a ready video', async () => {
      const token = await registerConfirmAndLogin(app, 'ready@example.com');
      const video = await makeReadyVideo(token);

      const res = await request(app.getHttpServer())
        .post(`/videos/${video.slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ part_number: 1, etag: '"x"' }] })
        .expect(409);
      expect(body(res).error).toBe('VIDEO_UPLOAD_NOT_IN_PROGRESS');
    });
  });

  describe('public read side', () => {
    it('serves a ready video to anonymous viewers', async () => {
      const token = await registerConfirmAndLogin(app, 'pub@example.com');
      const video = await makeReadyVideo(token);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}`)
        .expect(200);
      expect(body(res).status).toBe(VideoStatus.READY);
      expect(body(res).stream_url).toBe(`/videos/${video.slug}/stream`);
      expect(body(res).download_url).toBe(`/videos/${video.slug}/download`);
    });

    it('hides a draft from anonymous viewers and other users, but shows it to the owner', async () => {
      const owner = await registerConfirmAndLogin(app, 'owner2@example.com');
      const other = await registerConfirmAndLogin(app, 'other2@example.com');
      const created = await createVideo(owner).expect(201);
      const slug = body(created).slug;

      const anonymous = await request(app.getHttpServer())
        .get(`/videos/${slug}`)
        .expect(404);
      expect(body(anonymous).error).toBe('VIDEO_NOT_FOUND');
      await request(app.getHttpServer())
        .get(`/videos/${slug}`)
        .set('Authorization', `Bearer ${other}`)
        .expect(404);
      const own = await request(app.getHttpServer())
        .get(`/videos/${slug}`)
        .set('Authorization', `Bearer ${owner}`)
        .expect(200);
      expect(body(own).status).toBe(VideoStatus.DRAFT);

      const media = await request(app.getHttpServer())
        .get(`/videos/${slug}/stream`)
        .set('Authorization', `Bearer ${owner}`)
        .expect(409);
      expect(body(media).error).toBe('VIDEO_NOT_READY');
    });

    it('returns 404 for an unknown slug', async () => {
      await request(app.getHttpServer())
        .get('/videos/AAAAAAAAAAA/stream')
        .expect(404);
    });

    it('redirects stream to a storage URL that honours Range with 206', async () => {
      const token = await registerConfirmAndLogin(app, 'stream@example.com');
      const video = await makeReadyVideo(token);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}/stream`)
        .expect(302);
      const media = await fetch(res.headers.location, {
        headers: { Range: 'bytes=0-1023' },
      });
      expect(media.status).toBe(206);
      expect(media.headers.get('content-range')).toBe('bytes 0-1023/4096');
      expect(media.headers.get('content-type')).toBe('video/mp4');
      expect((await media.arrayBuffer()).byteLength).toBe(1024);
    });

    it('redirects download to a storage URL served as an attachment', async () => {
      const token = await registerConfirmAndLogin(app, 'dl@example.com');
      const video = await makeReadyVideo(token);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}/download`)
        .expect(302);
      const media = await fetch(res.headers.location);
      expect(media.status).toBe(200);
      expect(media.headers.get('content-disposition')).toContain(
        'attachment; filename="viagem.mp4"',
      );
      expect((await media.arrayBuffer()).byteLength).toBe(4096);
    });
  });
});
