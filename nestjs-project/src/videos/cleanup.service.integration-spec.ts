import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { CreateAuthTokens1777579850478 } from '../database/migrations/1777579850478-CreateAuthTokens';
import { CreateUsersAndChannels1775687773260 } from '../database/migrations/1775687773260-CreateUsersAndChannels';
import { CreateVideosTable1795916413313 } from '../database/migrations/1795916413313-CreateVideosTable';
import { AddOriginalFilenameToVideos1795974334647 } from '../database/migrations/1795974334647-AddOriginalFilenameToVideos';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { CleanupService } from './cleanup.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const ONE_HOUR = 60 * 60 * 1000;

describe('CleanupService (integration)', () => {
  let module: TestingModule;
  let service: CleanupService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue;
  let minAgeMs: number;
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
    service = module.get(CleanupService);
    storage = module.get(StorageService);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    videoRepository = dataSource.getRepository(Video);
    minAgeMs = module.get<ConfigType<typeof queueConfig>>(
      queueConfig.KEY,
    ).cleanupMinAgeMs;
  }, 60000);

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    const pending = await storage.listMultipartUploads('videos/');
    for (const upload of pending) {
      await storage.abortMultipartUpload(upload.key, upload.uploadId);
    }
    await queue.obliterate({ force: true });
    await module.close();
  });

  /** A moment far enough ahead that everything created now counts as old. */
  function afterMinAge(): Date {
    return new Date(Date.now() + minAgeMs + ONE_HOUR);
  }

  async function createChannel(): Promise<Channel> {
    counter += 1;
    const users = dataSource.getRepository(User);
    const channels = dataSource.getRepository(Channel);
    const user = await users.save(
      users.create({
        email: `cleanup_${counter}@example.com`,
        password: 'hashed',
      }),
    );
    return channels.save(
      channels.create({
        name: `Cleanup ${counter}`,
        nickname: `cleanup${counter}`,
        user_id: user.id,
      }),
    );
  }

  async function createVideo(
    status: VideoStatus,
    withUpload = false,
  ): Promise<Video> {
    const channel = await createChannel();
    const publicId = `clean${String(counter).padStart(6, '0')}`;
    const storageKey = `videos/${publicId}/original`;
    const uploadId = withUpload
      ? await storage.createMultipartUpload(storageKey, 'video/mp4')
      : null;
    if (!withUpload) {
      await storage.putObject(storageKey, Buffer.from('original'), 'video/mp4');
    }
    return videoRepository.save(
      videoRepository.create({
        public_id: publicId,
        owner_id: channel.id,
        status,
        storage_key: storageKey,
        upload_id: uploadId,
        declared_size_bytes: 8,
      }),
    );
  }

  async function listedUploadIds(): Promise<string[]> {
    const uploads = await storage.listMultipartUploads('videos/');
    return uploads.map((upload) => upload.uploadId);
  }

  it('aborts an abandoned multipart upload so it leaves the storage listing', async () => {
    const uploadId = await storage.createMultipartUpload(
      'videos/orphan-upload/original',
      'video/mp4',
    );
    expect(await listedUploadIds()).toContain(uploadId);

    const result = await service.run(afterMinAge());

    expect(result.abortedUploads).toBeGreaterThanOrEqual(1);
    expect(await listedUploadIds()).not.toContain(uploadId);
  });

  it('removes a failed video older than the minimum age with its objects', async () => {
    const video = await createVideo(VideoStatus.FAILED);
    const thumbnailKey = `videos/${video.public_id}/thumbnail.jpg`;
    await storage.putObject(thumbnailKey, Buffer.from('jpeg'), 'image/jpeg');
    await videoRepository.update(
      { id: video.id },
      { thumbnail_key: thumbnailKey },
    );
    await dataSource.query(
      `UPDATE "videos" SET "updated_at" = now() - interval '3 days' WHERE "id" = $1`,
      [video.id],
    );

    const result = await service.run();

    expect(result.removedVideos).toBe(1);
    expect(await videoRepository.findOneBy({ id: video.id })).toBeNull();
    expect(await storage.headObject(video.storage_key)).toBeNull();
    expect(await storage.headObject(thumbnailKey)).toBeNull();
  });

  it('removes an upload that never finished, aborting its multipart upload', async () => {
    const video = await createVideo(VideoStatus.UPLOADING, true);
    await dataSource.query(
      `UPDATE "videos" SET "created_at" = now() - interval '3 days' WHERE "id" = $1`,
      [video.id],
    );

    await service.run(afterMinAge());

    expect(await videoRepository.findOneBy({ id: video.id })).toBeNull();
    expect(await listedUploadIds()).not.toContain(video.upload_id);
  });

  it('keeps an upload in progress that is newer than the minimum age', async () => {
    const video = await createVideo(VideoStatus.UPLOADING, true);
    const recentFailed = await createVideo(VideoStatus.FAILED);

    const result = await service.run();

    expect(result.removedVideos).toBe(0);
    expect(await videoRepository.findOneBy({ id: video.id })).not.toBeNull();
    expect(await listedUploadIds()).toContain(video.upload_id);
    expect(
      await videoRepository.findOneBy({ id: recentFailed.id }),
    ).not.toBeNull();
    expect(await storage.headObject(recentFailed.storage_key)).not.toBeNull();
  });

  it('keeps videos that are ready, uploaded or processing, however old', async () => {
    const kept = [
      await createVideo(VideoStatus.READY),
      await createVideo(VideoStatus.UPLOADED),
      await createVideo(VideoStatus.PROCESSING),
    ];

    await service.run(afterMinAge());

    expect(await videoRepository.count()).toBe(kept.length);
  });

  it('queues video.process for an uploaded video whose job was never queued', async () => {
    const stalled = await createVideo(VideoStatus.UPLOADED);
    // A recent upload that must not be queued.
    await createVideo(VideoStatus.UPLOADED);
    await dataSource.query(
      `UPDATE "videos" SET "updated_at" = now() - interval '3 days' WHERE "id" = $1`,
      [stalled.id],
    );

    const result = await service.run();

    expect(result.requeuedVideos).toBe(1);
    const waiting = await queue.getJobs(['waiting']);
    expect(waiting).toHaveLength(1);
    expect(waiting[0].name).toBe('video.process');
    expect(waiting[0].data).toEqual({ videoId: stalled.id });
  });

  it('does not queue a second job for a video that already has one', async () => {
    const stalled = await createVideo(VideoStatus.UPLOADED);
    await dataSource.query(
      `UPDATE "videos" SET "updated_at" = now() - interval '3 days' WHERE "id" = $1`,
      [stalled.id],
    );

    await service.run();
    await service.run();

    expect(await queue.getJobs(['waiting'])).toHaveLength(1);
  });

  it('can run twice in a row without error and without changing the result', async () => {
    const video = await createVideo(VideoStatus.FAILED);
    await dataSource.query(
      `UPDATE "videos" SET "updated_at" = now() - interval '3 days' WHERE "id" = $1`,
      [video.id],
    );

    const first = await service.run(afterMinAge());
    const second = await service.run(afterMinAge());

    expect(first.removedVideos).toBe(1);
    expect(second).toEqual({
      abortedUploads: 0,
      removedVideos: 0,
      requeuedVideos: 0,
    });
    expect(await videoRepository.count()).toBe(0);
  });
});
