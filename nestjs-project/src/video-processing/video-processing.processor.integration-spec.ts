import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { BullRootModule } from '../queue/bull-root.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { testStorageConfig } from '../test/storage-test.helpers';
import { generateTestVideo, isJpeg } from '../test/video-fixture.helpers';
import {
  createUserWithChannel,
  insertVideo,
  TEST_QUEUE_PREFIX,
  testVideoConfig,
} from '../test/video-test.helpers';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import {
  VIDEO_PROCESSING_QUEUE,
  VideoProcessingProducer,
} from '../videos/video-processing.queue';
import { VideoStatus } from '../videos/video-status.enum';
import { videoThumbnailKey } from '../videos/videos.constants';
import { VideoProcessingModule } from './video-processing.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

async function waitForFinalStatus(
  dataSource: DataSource,
  id: string,
  timeoutMs = 30_000,
): Promise<Video> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const video = await dataSource.getRepository(Video).findOneByOrFail({ id });
    if (video.status !== VideoStatus.PROCESSING) return video;
    if (Date.now() > deadline) {
      throw new Error(`Video ${id} still processing after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe('VideoProcessor (integration — Redis, MinIO, Postgres, FFmpeg)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let producer: VideoProcessingProducer;
  const keys: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig, videoConfig],
        }),
        TypeOrmModule.forRoot({
          ...createTestDataSource(ALL_ENTITIES).options,
          synchronize: false,
        }),
        BullRootModule,
        VideoProcessingModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(testStorageConfig())
      .overrideProvider(videoConfig.KEY)
      .useValue(testVideoConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue({ ...queueConfig(), prefix: TEST_QUEUE_PREFIX })
      .compile();
    await moduleRef.init();

    dataSource = moduleRef.get(DataSource);
    storage = moduleRef.get(StorageService);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    producer = new VideoProcessingProducer(queue as never, testVideoConfig);
  });

  afterAll(async () => {
    await Promise.all(
      keys.map((k) => storage.deleteObject(k).catch(() => undefined)),
    );
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function processingVideoWith(body: Buffer): Promise<Video> {
    const { channel } = await createUserWithChannel(dataSource);
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      size_bytes: body.length,
    });
    keys.push(video.storage_key, videoThumbnailKey(video.id));
    await storage.putObject(video.storage_key, body, 'video/mp4');
    return video;
  }

  it('processes a real MP4 to ready with duration, metadata and thumbnail', async () => {
    const video = await processingVideoWith(await generateTestVideo(3));

    await producer.enqueue(video.id);
    const done = await waitForFinalStatus(dataSource, video.id);

    expect(done.status).toBe(VideoStatus.READY);
    expect(done.duration_seconds).toBeCloseTo(3, 0);
    expect(done.metadata).toEqual(
      expect.objectContaining({ width: 320, height: 240, video_codec: 'h264' }),
    );
    expect(done.thumbnail_key).toBe(videoThumbnailKey(video.id));
    expect(done.processed_at).toBeInstanceOf(Date);

    const thumbUrl = await storage.presignInternalGet(done.thumbnail_key!, 60);
    const thumb = Buffer.from(await (await fetch(thumbUrl)).arrayBuffer());
    expect(isJpeg(thumb)).toBe(true);
  }, 60_000);

  it('marks a non-video file as failed after a single attempt', async () => {
    const video = await processingVideoWith(Buffer.from('not a video at all'));

    await producer.enqueue(video.id);
    const done = await waitForFinalStatus(dataSource, video.id);

    expect(done.status).toBe(VideoStatus.FAILED);
    expect(done.processing_error).toBeTruthy();
    const job = await queue.getJob(`video-${video.id}`);
    expect(job?.attemptsMade).toBe(1);
  }, 60_000);
});
