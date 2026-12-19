import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import {
  InvalidUploadPartsException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import appConfig from '../config/app.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { putPart, testStorageConfig } from '../test/storage-test.helpers';
import {
  createUserWithChannel,
  TEST_PART_SIZE,
  TEST_QUEUE_PREFIX,
  testAppConfig,
  testVideoConfig,
} from '../test/video-test.helpers';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import {
  VIDEO_PROCESSING_QUEUE,
  VideoProcessingProducer,
  videoProcessingJobId,
} from './video-processing.queue';
import { VideoStatus } from './video-status.enum';
import { VideoUploadsService } from './video-uploads.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const KiB = 1024;

describe('VideoUploadsService (integration — Postgres, MinIO, Redis)', () => {
  let moduleRef: TestingModule;
  let service: VideoUploadsService;
  let storage: StorageService;
  let dataSource: DataSource;
  let queue: Queue;

  beforeAll(async () => {
    const queueCfg = queueConfig();
    moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          ...createTestDataSource(ALL_ENTITIES).options,
          synchronize: false,
        }),
        TypeOrmModule.forFeature([Video]),
        BullModule.forRoot({
          connection: { host: queueCfg.host, port: queueCfg.port },
          prefix: TEST_QUEUE_PREFIX,
        }),
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
      ],
      providers: [
        VideoUploadsService,
        VideoProcessingProducer,
        ChannelsService,
        StorageService,
        { provide: storageConfig.KEY, useValue: testStorageConfig() },
        { provide: videoConfig.KEY, useValue: testVideoConfig },
        { provide: appConfig.KEY, useValue: testAppConfig },
      ],
    }).compile();
    await moduleRef.init();

    service = moduleRef.get(VideoUploadsService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    queue = moduleRef.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  async function initiate(userId: string, fileSize: number) {
    return service.initiate(userId, {
      title: 'Integration video',
      file_name: 'clip.mp4',
      file_size: fileSize,
      content_type: 'video/mp4',
    });
  }

  it('persists a draft before any byte is uploaded and opens the multipart upload', async () => {
    const { user, channel } = await createUserWithChannel(dataSource);

    const result = await initiate(user.id, TEST_PART_SIZE + 10 * KiB);

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: result.id });
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(row.channel_id).toBe(channel.id);
    expect(row.upload_id).toEqual(expect.any(String));
    expect(result.upload.part_count).toBe(2);
    expect(
      await storage.listUploadedParts(row.storage_key, row.upload_id!),
    ).toEqual([]);
  });

  it('aborts the multipart upload when the draft cannot be inserted (compensation)', async () => {
    const { user } = await createUserWithChannel(dataSource);
    const abortSpy = jest.spyOn(storage, 'abortMultipartUpload');
    const saveSpy = jest
      .spyOn(dataSource.getRepository(Video), 'save')
      .mockRejectedValueOnce(new Error('insert failed'));

    await expect(initiate(user.id, 1024)).rejects.toThrow('insert failed');

    expect(abortSpy).toHaveBeenCalledTimes(1);
    const [key, uploadId] = abortSpy.mock.calls[0];
    await expect(storage.listUploadedParts(key, uploadId)).rejects.toThrow();
    expect(await dataSource.getRepository(Video).count()).toBe(0);
    saveSpy.mockRestore();
    abortSpy.mockRestore();
  });

  it('reports uploaded parts and re-signs only the missing ones (resume)', async () => {
    const { user } = await createUserWithChannel(dataSource);
    const created = await initiate(user.id, TEST_PART_SIZE + 10 * KiB);
    const etag = await putPart(
      created.upload.parts[0].url,
      Buffer.alloc(TEST_PART_SIZE, 1),
    );

    const status = await service.getUploadStatus(user.id, created.slug);

    expect(status.uploaded_parts).toEqual([
      { part_number: 1, etag, size: TEST_PART_SIZE },
    ]);
    expect(status.parts.map((p) => p.part_number)).toEqual([2]);
  });

  it('completes the upload, moves to processing and enqueues exactly one job', async () => {
    const { user } = await createUserWithChannel(dataSource);
    const size = TEST_PART_SIZE + 10 * KiB;
    const created = await initiate(user.id, size);
    const etag1 = await putPart(
      created.upload.parts[0].url,
      Buffer.alloc(TEST_PART_SIZE, 1),
    );
    const etag2 = await putPart(
      created.upload.parts[1].url,
      Buffer.alloc(10 * KiB, 2),
    );
    const parts = [
      { part_number: 1, etag: etag1 },
      { part_number: 2, etag: etag2 },
    ];

    const result = await service.complete(user.id, created.slug, { parts });
    // A client retry must not create a second job
    await service.complete(user.id, created.slug, { parts });

    expect(result.status).toBe(VideoStatus.PROCESSING);
    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: created.id });
    expect(row.status).toBe(VideoStatus.PROCESSING);
    expect(row.upload_id).toBeNull();
    expect(await storage.getObjectSize(row.storage_key)).toBe(size);

    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe(videoProcessingJobId(created.id));
    expect(jobs[0].name).toBe('video.process');
    expect(jobs[0].data).toEqual({ videoId: created.id });
    expect(jobs[0].opts.attempts).toBe(testVideoConfig.processingAttempts);
  });

  it('keeps the video as draft when the storage rejects the parts', async () => {
    const { user } = await createUserWithChannel(dataSource);
    const created = await initiate(user.id, 1024);
    await putPart(created.upload.parts[0].url, Buffer.alloc(1024, 1));

    await expect(
      service.complete(user.id, created.slug, {
        parts: [{ part_number: 1, etag: '"ffffffffffffffffffffffffffffffff"' }],
      }),
    ).rejects.toBeInstanceOf(InvalidUploadPartsException);

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: created.id });
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(await queue.count()).toBe(0);
  });

  it('marks the video failed when the stored size differs from the declared one', async () => {
    const { user } = await createUserWithChannel(dataSource);
    const created = await initiate(user.id, 2048);
    const etag = await putPart(created.upload.parts[0].url, Buffer.alloc(1024));

    await expect(
      service.complete(user.id, created.slug, {
        parts: [{ part_number: 1, etag }],
      }),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_SIZE_MISMATCH' });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: created.id });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.processing_error).toContain('does not match');
    await expect(storage.getObjectSize(row.storage_key)).rejects.toThrow();
  });

  it('hides another user upload behind VideoNotFoundException', async () => {
    const { user: owner } = await createUserWithChannel(dataSource);
    const { user: intruder } = await createUserWithChannel(dataSource);
    const created = await initiate(owner.id, 1024);

    await expect(
      service.getUploadStatus(intruder.id, created.slug),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
