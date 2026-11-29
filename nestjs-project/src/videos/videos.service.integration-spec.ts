import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { CreateAuthTokens1777579850478 } from '../database/migrations/1777579850478-CreateAuthTokens';
import { CreateUsersAndChannels1775687773260 } from '../database/migrations/1775687773260-CreateUsersAndChannels';
import { CreateVideosTable1795916413313 } from '../database/migrations/1795916413313-CreateVideosTable';
import { AddOriginalFilenameToVideos1795974334647 } from '../database/migrations/1795974334647-AddOriginalFilenameToVideos';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { requestPresigned } from '../test/presigned-request';
import { User } from '../users/entities/user.entity';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { VideoStatus } from './video-status.enum';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';
import {
  MAX_UPLOAD_SIZE_BYTES,
  VIDEO_PROCESS_JOB_NAME,
} from './videos.constants';

const ALL_ENTITIES = [User, Channel, Video];
const CONTENT = Buffer.from('0123456789'); // 10 bytes, a single part

describe('VideosService (upload flow, integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let storage: StorageService;
  let storageSettings: ConfigType<typeof storageConfig>;
  let queue: Queue;
  let videoRepository: Repository<Video>;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let channelCounter = 0;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, {
            synchronize: false,
            migrations: [
              CreateUsersAndChannels1775687773260,
              CreateAuthTokens1777579850478,
              CreateVideosTable1795916413313,
              AddOriginalFilenameToVideos1795974334647,
            ],
          }).options,
        ),
        VideosModule,
      ],
    }).compile();

    await module.init();

    dataSource = module.get(DataSource);
    await dataSource.runMigrations();

    service = module.get(VideosService);
    storage = module.get(StorageService);
    storageSettings = module.get<ConfigType<typeof storageConfig>>(
      storageConfig.KEY,
    );
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    videoRepository = dataSource.getRepository(Video);
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    // Abort the multipart uploads these tests opened and did not complete.
    const pending = await storage.listMultipartUploads('videos/');
    for (const upload of pending) {
      await storage.abortMultipartUpload(upload.key, upload.uploadId);
    }
    await queue.obliterate({ force: true });
    await module.close();
  });

  async function createChannel(): Promise<Channel> {
    channelCounter += 1;
    const user = await userRepository.save(
      userRepository.create({
        email: `upload_owner_${channelCounter}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Uploader ${channelCounter}`,
        nickname: `uploader${channelCounter}`,
        user_id: user.id,
      }),
    );
  }

  async function uploadPart(
    publicId: string,
    channelId: string,
    content: Buffer,
  ): Promise<string> {
    const { parts } = await service.getPartUrls(channelId, publicId, [1]);
    const response = await requestPresigned(
      parts[0].url,
      storageSettings.endpoint,
      'PUT',
      {},
      content,
    );
    expect(response.status).toBe(200);
    return response.headers.etag as string;
  }

  it('opens a real multipart upload and stores the draft in the uploading state', async () => {
    const channel = await createChannel();

    const result = await service.initUpload(channel.id, {
      sizeBytes: CONTENT.length,
      contentType: 'video/mp4',
    });

    const row = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    expect(row.status).toBe(VideoStatus.UPLOADING);
    expect(row.owner_id).toBe(channel.id);
    expect(row.upload_id).toEqual(expect.any(String));

    const open = await storage.listMultipartUploads(row.storage_key);
    expect(open.map((upload) => upload.uploadId)).toContain(row.upload_id);
    await storage.abortMultipartUpload(
      row.storage_key,
      row.upload_id as string,
    );
  });

  it('rejects a declared size above 10GB and creates no video', async () => {
    const channel = await createChannel();

    await expect(
      service.initUpload(channel.id, {
        sizeBytes: MAX_UPLOAD_SIZE_BYTES + 1,
        contentType: 'video/mp4',
      }),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_EXCEEDED' });

    expect(await videoRepository.count()).toBe(0);
  });

  it('completes a valid upload, marks it uploaded and enqueues video.process', async () => {
    const channel = await createChannel();
    const { publicId } = await service.initUpload(channel.id, {
      sizeBytes: CONTENT.length,
      contentType: 'video/mp4',
    });
    const etag = await uploadPart(publicId, channel.id, CONTENT);

    const result = await service.completeUpload(channel.id, publicId, [
      { partNumber: 1, etag },
    ]);

    expect(result).toEqual({ publicId, status: VideoStatus.UPLOADED });
    const row = await videoRepository.findOneByOrFail({ public_id: publicId });
    expect(row.status).toBe(VideoStatus.UPLOADED);

    const waiting = await queue.getJobs(['waiting']);
    const job = waiting.find((j) => j.name === VIDEO_PROCESS_JOB_NAME);
    expect(job?.data).toEqual({ videoId: row.id });
  });

  it('issues part URLs signed with the public host', async () => {
    const channel = await createChannel();
    const { publicId } = await service.initUpload(channel.id, {
      sizeBytes: CONTENT.length,
      contentType: 'video/mp4',
    });

    const { parts } = await service.getPartUrls(channel.id, publicId, [1]);

    expect(new URL(parts[0].url).host).toBe(
      new URL(storageSettings.publicEndpoint).host,
    );
    await storage.abortMultipartUpload(
      (await videoRepository.findOneByOrFail({ public_id: publicId }))
        .storage_key,
      (await videoRepository.findOneByOrFail({ public_id: publicId }))
        .upload_id as string,
    );
  });

  it('fails with UPLOAD_SIZE_MISMATCH when the stored size differs and marks the video failed', async () => {
    const channel = await createChannel();
    const { publicId } = await service.initUpload(channel.id, {
      sizeBytes: CONTENT.length,
      contentType: 'video/mp4',
    });
    const etag = await uploadPart(
      publicId,
      channel.id,
      Buffer.from('0123456789AB'), // 12 bytes against 10 declared
    );

    await expect(
      service.completeUpload(channel.id, publicId, [{ partNumber: 1, etag }]),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_MISMATCH' });

    const row = await videoRepository.findOneByOrFail({ public_id: publicId });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toBe('UPLOAD_SIZE_MISMATCH');
    const waiting = await queue.getJobs(['waiting']);
    expect(
      waiting.filter((j) => j.name === VIDEO_PROCESS_JOB_NAME),
    ).toHaveLength(0);
  });

  it('rejects part-urls and complete with INVALID_VIDEO_STATE once the upload is completed', async () => {
    const channel = await createChannel();
    const { publicId } = await service.initUpload(channel.id, {
      sizeBytes: CONTENT.length,
      contentType: 'video/mp4',
    });
    const etag = await uploadPart(publicId, channel.id, CONTENT);
    await service.completeUpload(channel.id, publicId, [
      { partNumber: 1, etag },
    ]);

    await expect(
      service.getPartUrls(channel.id, publicId, [1]),
    ).rejects.toMatchObject({ errorCode: 'INVALID_VIDEO_STATE' });
    await expect(
      service.completeUpload(channel.id, publicId, [{ partNumber: 1, etag }]),
    ).rejects.toMatchObject({ errorCode: 'INVALID_VIDEO_STATE' });
  });

  it('returns VIDEO_NOT_FOUND to a channel that does not own the video', async () => {
    const owner = await createChannel();
    const stranger = await createChannel();
    const { publicId } = await service.initUpload(owner.id, {
      sizeBytes: CONTENT.length,
      contentType: 'video/mp4',
    });

    await expect(
      service.getPartUrls(stranger.id, publicId, [1]),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });
    await expect(
      service.completeUpload(stranger.id, publicId, [
        { partNumber: 1, etag: 'x' },
      ]),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });

    const row = await videoRepository.findOneByOrFail({ public_id: publicId });
    await storage.abortMultipartUpload(
      row.storage_key,
      row.upload_id as string,
    );
  });
});
