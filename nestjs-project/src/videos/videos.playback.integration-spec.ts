import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { CreateAuthTokens1777579850478 } from '../database/migrations/1777579850478-CreateAuthTokens';
import { CreateUsersAndChannels1775687773260 } from '../database/migrations/1775687773260-CreateUsersAndChannels';
import { CreateVideosTable1795916413313 } from '../database/migrations/1795916413313-CreateVideosTable';
import { AddOriginalFilenameToVideos1795974334647 } from '../database/migrations/1795974334647-AddOriginalFilenameToVideos';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { requestPresigned } from '../test/presigned-request';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const CONTENT = Buffer.from('0123456789abcdefghij'.repeat(10));

describe('VideosService (playback, integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let storage: StorageService;
  let storageSettings: ConfigType<typeof storageConfig>;
  let queue: Queue;
  let videoRepository: Repository<Video>;
  let counter = 0;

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
  }, 60000);

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  async function createChannel(): Promise<Channel> {
    counter += 1;
    const users = dataSource.getRepository(User);
    const channels = dataSource.getRepository(Channel);
    const user = await users.save(
      users.create({
        email: `playback_${counter}@example.com`,
        password: 'hashed',
      }),
    );
    return channels.save(
      channels.create({
        name: `Playback ${counter}`,
        nickname: `playback${counter}`,
        user_id: user.id,
      }),
    );
  }

  /** Stores a real object in MinIO and a video row pointing at it. */
  async function createVideo(
    channel: Channel,
    status: VideoStatus,
    originalFilename: string | null = null,
  ): Promise<Video> {
    const publicId = `play${String(counter).padStart(7, '0')}${status.length}`;
    const key = `videos/${publicId}/original`;
    await storage.putObject(key, CONTENT, 'video/mp4');
    return videoRepository.save(
      videoRepository.create({
        public_id: publicId,
        owner_id: channel.id,
        status,
        storage_key: key,
        declared_size_bytes: CONTENT.length,
        original_filename: originalFilename,
      }),
    );
  }

  it('gives a stream URL that the storage serves with 206 for a Range request', async () => {
    const channel = await createChannel();
    const video = await createVideo(channel, VideoStatus.READY);

    const { url } = await service.getStreamUrl(channel.id, video.public_id);
    const response = await requestPresigned(
      url,
      storageSettings.endpoint,
      'GET',
      { Range: 'bytes=0-9' },
    );

    expect(response.status).toBe(206);
    expect(response.headers['content-range']).toBe(
      `bytes 0-9/${CONTENT.length}`,
    );
    expect(response.body.toString()).toBe('0123456789');
  });

  it('gives a download URL that the storage serves as an attachment', async () => {
    const channel = await createChannel();
    const video = await createVideo(
      channel,
      VideoStatus.READY,
      'Férias 2026.mp4',
    );

    const { url } = await service.getDownloadUrl(channel.id, video.public_id);
    const response = await requestPresigned(
      url,
      storageSettings.endpoint,
      'GET',
    );

    expect(response.status).toBe(200);
    const encoded = `F%C3%A9rias%202026-${video.public_id}.mp4`;
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="F_rias 2026-${video.public_id}.mp4"; filename*=UTF-8''${encoded}`,
    );
  });

  it('gives a thumbnail URL that the storage serves', async () => {
    const channel = await createChannel();
    const video = await createVideo(channel, VideoStatus.READY);
    const thumbnailKey = `videos/${video.public_id}/thumbnail.jpg`;
    await storage.putObject(thumbnailKey, Buffer.from('jpeg'), 'image/jpeg');
    await videoRepository.update(
      { id: video.id },
      { thumbnail_key: thumbnailKey, duration_seconds: 3 },
    );

    const view = await service.getVideo(channel.id, video.public_id);
    const response = await requestPresigned(
      view.thumbnailUrl!,
      storageSettings.endpoint,
      'GET',
    );

    expect(view.durationSeconds).toBe(3);
    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('jpeg');
  });

  it('refuses stream and download with VIDEO_NOT_READY before the video is ready', async () => {
    const channel = await createChannel();
    const video = await createVideo(channel, VideoStatus.PROCESSING);

    await expect(
      service.getStreamUrl(channel.id, video.public_id),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_READY' });
    await expect(
      service.getDownloadUrl(channel.id, video.public_id),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_READY' });
  });

  it('refuses every read with VIDEO_NOT_FOUND for another owner', async () => {
    const owner = await createChannel();
    const other = await createChannel();
    const video = await createVideo(owner, VideoStatus.READY);

    for (const read of [
      () => service.getVideo(other.id, video.public_id),
      () => service.getStreamUrl(other.id, video.public_id),
      () => service.getDownloadUrl(other.id, video.public_id),
    ]) {
      await expect(read()).rejects.toMatchObject({
        errorCode: 'VIDEO_NOT_FOUND',
      });
    }
  });
});
