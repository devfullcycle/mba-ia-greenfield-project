import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import {
  InvalidUploadStateException,
  UploadNotCompleteException,
} from '../common/exceptions/domain.exception';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { VIDEO_PROCESS_QUEUE } from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { QueueService } from '../queue/queue.service';
import { sourceKey } from '../storage/storage-keys';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideosService } from './videos.service';
import { TEST_QUEUE_SCHEMA } from '../test/queue-schema';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const SIZE = 1024;

describe('VideosService.completeUpload (integration)', () => {
  let dataSource: DataSource;
  let moduleRef: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let queue: QueueService;
  let channelsService: ChannelsService;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, databaseConfig, queueConfig],
        }),
        StorageModule,
        QueueModule,
      ],
    }).compile();
    await moduleRef.init();
    storage = moduleRef.get(StorageService);
    queue = moduleRef.get(QueueService);
    service = new VideosService(
      dataSource.getRepository(Video),
      dataSource.getRepository(Channel),
      storage,
      storageConfig(),
      queue,
      dataSource,
    );
    channelsService = new ChannelsService(dataSource);
  });

  afterAll(async () => {
    await moduleRef.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await dataSource.query(
      `DELETE FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = $1`,
      [VIDEO_PROCESS_QUEUE],
    );
    jest.restoreAllMocks();
  });

  async function createDraft(): Promise<{ userId: string; publicId: string }> {
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: `complete_${++counter}@example.com`,
        password: 'hashed',
      }),
    );
    await channelsService.createChannel(user.id, user.email);
    const { public_id } = await service.createDraft(user.id, {
      filename: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: SIZE,
    });
    return { userId: user.id, publicId: public_id };
  }

  const videoRow = (publicId: string) =>
    dataSource.getRepository(Video).findOneByOrFail({ public_id: publicId });

  const jobsFor = (videoId: string) =>
    dataSource.query<{ data: { videoId: string } }[]>(
      `SELECT data FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = $1 AND data->>'videoId' = $2`,
      [VIDEO_PROCESS_QUEUE, videoId],
    );

  async function putSource(publicId: string, size: number): Promise<void> {
    const { id } = await videoRow(publicId);
    await storage.putObject(sourceKey(id), Buffer.alloc(size), 'video/mp4');
  }

  it('persists status uploaded and the job together', async () => {
    const { userId, publicId } = await createDraft();
    await putSource(publicId, SIZE);

    const result = await service.completeUpload(publicId, userId);

    const video = await videoRow(publicId);
    expect(result.processing_status).toBe('uploaded');
    expect(video.processing_status).toBe('uploaded');
    expect(video.upload_id).toBeNull();
    const jobs = await jobsFor(video.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({ videoId: video.id });
  });

  it('rolls back the status and the job when the enqueue fails', async () => {
    const { userId, publicId } = await createDraft();
    await putSource(publicId, SIZE);
    const original = queue.enqueueVideoProcessing.bind(
      queue,
    ) as typeof queue.enqueueVideoProcessing;
    jest
      .spyOn(queue, 'enqueueVideoProcessing')
      .mockImplementationOnce(async (videoId, options) => {
        await original(videoId, options);
        throw new Error('enqueue failed');
      });

    await expect(service.completeUpload(publicId, userId)).rejects.toThrow(
      'enqueue failed',
    );

    const video = await videoRow(publicId);
    expect(video.processing_status).toBe('pending_upload');
    expect(video.upload_id).toEqual(expect.any(String));
    expect(await jobsFor(video.id)).toHaveLength(0);
  });

  it('keeps pending_upload when the source object is missing', async () => {
    const { userId, publicId } = await createDraft();

    await expect(
      service.completeUpload(publicId, userId),
    ).rejects.toBeInstanceOf(UploadNotCompleteException);

    const video = await videoRow(publicId);
    expect(video.processing_status).toBe('pending_upload');
    expect(await jobsFor(video.id)).toHaveLength(0);
  });

  it('does not create a second job on a repeated completion', async () => {
    const { userId, publicId } = await createDraft();
    await putSource(publicId, SIZE);
    await service.completeUpload(publicId, userId);

    await expect(
      service.completeUpload(publicId, userId),
    ).rejects.toBeInstanceOf(InvalidUploadStateException);

    expect(await jobsFor((await videoRow(publicId)).id)).toHaveLength(1);
  });
});
