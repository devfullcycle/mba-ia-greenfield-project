import { randomUUID } from 'crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import type { JobWithMetadata } from 'pg-boss';
import { DataSource } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import type { VideoProcessingJobData } from '../../queue/queue.types';
import { cleanAllTables } from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from '../../videos/entities/video.entity';
import { generatePublicId } from '../../videos/public-id.util';
import {
  VideoFailureReason,
  VideoProcessingStatus,
  videoStorageKeys,
} from '../../videos/videos.constants';
import { WorkerModule } from '../worker.module';
import { VideoProcessingDeadLetterHandler } from './video-processing-dlq.handler';

describe('VideoProcessingDeadLetterHandler (integration)', () => {
  let module: TestingModule;
  let handler: VideoProcessingDeadLetterHandler;
  let dataSource: DataSource;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    handler = module.get(VideoProcessingDeadLetterHandler);
    dataSource = module.get(DataSource);
  }, 60000);

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  const seedVideo = async (overrides: Partial<Video>): Promise<Video> => {
    const user = await dataSource.getRepository(User).save({
      email: `dlq_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'DLQ',
      nickname: `dlq_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
    const id = randomUUID();
    return dataSource.getRepository(Video).save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: videoStorageKeys.original(id),
      upload_id: null,
      ...overrides,
    });
  };

  /** A dead letter job as pg-boss delivers it with `includeMetadata`. */
  const deadLetterJobFor = (
    video: Video,
  ): JobWithMetadata<VideoProcessingJobData> =>
    ({
      id: randomUUID(),
      name: 'video-processing-dlq',
      data: { video_id: video.id },
      sourceName: 'video-processing',
      sourceId: randomUUID(),
      sourceRetryCount: 2,
      sourceOutput: { message: 'ffprobe exited with 1: Server returned 5XX' },
      signal: new AbortController().signal,
    }) as unknown as JobWithMetadata<VideoProcessingJobData>;

  const reload = (video: Video): Promise<Video> =>
    dataSource.getRepository(Video).findOneByOrFail({ id: video.id });

  it('should mark a video still in processing as failed with PROCESSING_FAILED', async () => {
    const video = await seedVideo({
      processing_status: VideoProcessingStatus.PROCESSING,
    });

    await handler.handle(deadLetterJobFor(video));

    expect(await reload(video)).toMatchObject({
      processing_status: VideoProcessingStatus.FAILED,
      failure_reason: VideoFailureReason.PROCESSING_FAILED,
    });
  });

  it.each([
    [VideoProcessingStatus.READY, null],
    [VideoProcessingStatus.FAILED, VideoFailureReason.UNSUPPORTED_FORMAT],
  ])(
    'should leave a video already %s unchanged',
    async (status, failureReason) => {
      const video = await seedVideo({
        processing_status: status,
        failure_reason: failureReason,
      });

      await handler.handle(deadLetterJobFor(video));

      expect(await reload(video)).toMatchObject({
        processing_status: status,
        failure_reason: failureReason,
      });
    },
  );
});
