import { getQueueToken } from '@nestjs/bullmq';
import {
  INestApplication,
  INestApplicationContext,
  ValidationPipe,
} from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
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
import { generateTestVideo, isJpeg } from '../src/test/video-fixture.helpers';
import {
  TEST_PART_SIZE,
  TEST_QUEUE_PREFIX,
  testVideoConfig,
} from '../src/test/video-test.helpers';
import { Video } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-processing.queue';
import { VideoStatus } from '../src/videos/video-status.enum';
import { videoThumbnailKey } from '../src/videos/videos.constants';
import { WorkerModule } from '../src/worker.module';
import {
  body,
  registerConfirmAndLogin,
  type VideoApiBody,
} from './video-e2e.helpers';

/**
 * Full Fase 03 pipeline: API (pre-register, direct multipart upload,
 * complete) → BullMQ → worker (ffprobe + thumbnail) → public playback.
 * The worker runs in-process on the isolated test queue prefix.
 */
describe('Video pipeline (e2e)', () => {
  let app: INestApplication<App>;
  let worker: INestApplicationContext;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  const keys: string[] = [];

  const overrides = (builder: TestingModuleBuilder) =>
    builder
      .overrideProvider(storageConfig.KEY)
      .useValue(testStorageConfig())
      .overrideProvider(videoConfig.KEY)
      .useValue(testVideoConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: TEST_QUEUE_PREFIX });

  beforeAll(async () => {
    const apiModule = await overrides(
      Test.createTestingModule({ imports: [AppModule] }),
    ).compile();
    app = apiModule.createNestApplication();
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

    const workerModule = await overrides(
      Test.createTestingModule({ imports: [WorkerModule] }),
    ).compile();
    worker = await workerModule.init();

    dataSource = apiModule.get(DataSource);
    storage = apiModule.get(StorageService);
    queue = apiModule.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    apiModule.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  }, 30_000);

  afterAll(async () => {
    await Promise.all(
      keys.map((k) => storage.deleteObject(k).catch(() => undefined)),
    );
    await queue.obliterate({ force: true });
    await worker.close();
    await app.close();
  });

  it('uploads, processes and streams a real video', async () => {
    const token = await registerConfirmAndLogin(app, 'pipeline@example.com');
    // Pad the MP4 past one part so the multipart path is really exercised;
    // trailing bytes after the moov/mdat boxes are ignored by demuxers.
    const mp4 = await generateTestVideo(3);
    const file = Buffer.concat([
      mp4,
      Buffer.alloc(Math.max(0, TEST_PART_SIZE + 1 - mp4.length)),
    ]);

    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Pipeline',
        file_name: 'pipeline.mp4',
        file_size: file.length,
        content_type: 'video/mp4',
      })
      .expect(201);
    const { slug, upload } = body(created);
    expect(upload.part_count).toBe(2);
    const row = await dataSource.getRepository(Video).findOneByOrFail({ slug });
    keys.push(row.storage_key, videoThumbnailKey(row.id));

    const parts: { part_number: number; etag: string }[] = [];
    for (const part of upload.parts) {
      const start = (part.part_number - 1) * upload.part_size;
      parts.push({
        part_number: part.part_number,
        etag: await putPart(
          part.url,
          file.subarray(start, start + upload.part_size),
        ),
      });
    }

    await request(app.getHttpServer())
      .post(`/videos/${slug}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);

    let video: VideoApiBody;
    const deadline = Date.now() + 45_000;
    do {
      await new Promise((r) => setTimeout(r, 250));
      video = body(
        await request(app.getHttpServer())
          .get(`/videos/${slug}`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200),
      );
    } while (video.status === VideoStatus.PROCESSING && Date.now() < deadline);

    expect(video.status).toBe(VideoStatus.READY);
    expect(video.duration_seconds).toBeGreaterThan(0);
    expect(video.metadata).toEqual(
      expect.objectContaining({ width: 320, height: 240 }),
    );
    expect(video.thumbnail_url).toBe(`/videos/${slug}/thumbnail`);

    // Ready videos are public: no token from here on.
    const thumbRedirect = await request(app.getHttpServer())
      .get(`/videos/${slug}/thumbnail`)
      .expect(302);
    const thumb = await fetch(thumbRedirect.headers.location);
    expect(thumb.headers.get('content-type')).toBe('image/jpeg');
    expect(isJpeg(Buffer.from(await thumb.arrayBuffer()))).toBe(true);

    const streamRedirect = await request(app.getHttpServer())
      .get(`/videos/${slug}/stream`)
      .expect(302);
    const chunk = await fetch(streamRedirect.headers.location, {
      headers: { Range: 'bytes=0-99' },
    });
    expect(chunk.status).toBe(206);
    expect(chunk.headers.get('content-range')).toBe(
      `bytes 0-99/${file.length}`,
    );
  }, 90_000);
});
