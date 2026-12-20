import { randomBytes, randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { PgBoss } from 'pg-boss';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import storageConfig from '../config/storage.config';
import { PG_BOSS, QUEUE_NAMES } from '../queue/queue.constants';
import { QueueService } from '../queue/queue.service';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import {
  UPLOAD_PART_SIZE_BYTES,
  VideoProcessingStatus,
} from './videos.constants';
import { VideoNotFoundException } from './videos.exceptions';
import { generatePublicId } from './public-id.util';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let videosService: VideosService;
  let storageService: StorageService;
  let dataSource: DataSource;
  let boss: PgBoss;
  const openUploads: { key: string; uploadId: string }[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [databaseConfig, storageConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        VideosModule,
      ],
    }).compile();
    videosService = module.get(VideosService);
    storageService = module.get(StorageService);
    dataSource = module.get(DataSource);
    boss = module.get(PG_BOSS);
  }, 60000);

  afterAll(async () => {
    for (const { key, uploadId } of openUploads) {
      await storageService.abortMultipartUpload(key, uploadId);
    }
    await cleanAllTables(dataSource);
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  const seedUserWithChannel = async (): Promise<{
    userId: string;
    channelId: string;
  }> => {
    const user = await dataSource.getRepository(User).save({
      email: `uploader_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'Uploader',
      nickname: `uploader_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
    return { userId: user.id, channelId: channel.id };
  };

  it('should persist the draft in the user channel and open the multipart upload in storage', async () => {
    const { userId, channelId } = await seedUserWithChannel();

    const result = await videosService.initUpload(userId, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 52428800,
    });

    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: result.public_id });
    openUploads.push({ key: video.storage_key, uploadId: video.upload_id! });

    expect(video).toMatchObject({
      channel_id: channelId,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 52428800,
      storage_key: `videos/${video.id}/original`,
      processing_status: VideoProcessingStatus.UPLOADING,
    });
    expect(video.upload_id).toEqual(expect.any(String));
    // ListParts fails with NoSuchUpload unless the multipart upload is open.
    await expect(
      storageService.listParts(video.storage_key, video.upload_id!),
    ).resolves.toEqual([]);
  });

  describe('signParts', () => {
    const createDraft = async (userId: string): Promise<Video> => {
      const { public_id } = await videosService.initUpload(userId, {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: 52428800,
      });
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id });
      openUploads.push({ key: video.storage_key, uploadId: video.upload_id! });
      return video;
    };

    it('should return a URL that accepts the part PUT, after which ListParts lists the part', async () => {
      const { userId } = await seedUserWithChannel();
      const video = await createDraft(userId);

      const { parts } = await videosService.signParts(userId, video.public_id, {
        part_numbers: [1],
      });
      const response = await fetch(parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(randomBytes(UPLOAD_PART_SIZE_BYTES)),
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('etag')).toEqual(expect.any(String));
      const listed = await storageService.listParts(
        video.storage_key,
        video.upload_id!,
      );
      expect(listed.map((part) => part.partNumber)).toEqual([1]);
    });

    it("should not find another user's video", async () => {
      const owner = await seedUserWithChannel();
      const other = await seedUserWithChannel();
      const video = await createDraft(owner.userId);

      await expect(
        videosService.signParts(other.userId, video.public_id, {
          part_numbers: [1],
        }),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('completeUpload', () => {
    const SIZE = 20971520; // part 1: 16 MiB, part 2: 4 MiB

    const createUploadedDraft = async (userId: string): Promise<Video> => {
      const { public_id } = await videosService.initUpload(userId, {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: SIZE,
      });
      const { parts } = await videosService.signParts(userId, public_id, {
        part_numbers: [1, 2],
      });
      for (const [index, size] of [
        UPLOAD_PART_SIZE_BYTES,
        SIZE - UPLOAD_PART_SIZE_BYTES,
      ].entries()) {
        const response = await fetch(parts[index].url, {
          method: 'PUT',
          body: new Uint8Array(randomBytes(size)),
        });
        expect(response.status).toBe(200);
      }
      return dataSource.getRepository(Video).findOneByOrFail({ public_id });
    };

    const jobsFor = async (videoId: string) =>
      boss.findJobs(QUEUE_NAMES.VIDEO_PROCESSING, {
        data: { video_id: videoId },
      });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should complete the object, set processing and create exactly one job', async () => {
      const { userId } = await seedUserWithChannel();
      const draft = await createUploadedDraft(userId);

      await videosService.completeUpload(userId, draft.public_id);

      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: draft.id });
      expect(video.processing_status).toBe(VideoProcessingStatus.PROCESSING);
      expect(video.upload_id).toBeNull();
      await expect(
        storageService.headObject(draft.storage_key),
      ).resolves.toMatchObject({ contentLength: SIZE });
      const jobs = await jobsFor(draft.id);
      expect(jobs).toHaveLength(1);
      await boss.deleteJob(
        QUEUE_NAMES.VIDEO_PROCESSING,
        jobs.map((job) => job.id),
      );
      await storageService.deleteObject(draft.storage_key);
    });

    it('should keep the video uploading and create no job when the enqueue fails, and accept a retry', async () => {
      const { userId } = await seedUserWithChannel();
      const draft = await createUploadedDraft(userId);
      const queueService = module.get(QueueService);
      const send = jest
        .spyOn(queueService, 'sendInTransaction')
        .mockRejectedValueOnce(new Error('queue unavailable'));

      await expect(
        videosService.completeUpload(userId, draft.public_id),
      ).rejects.toThrow('queue unavailable');

      const afterFailure = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: draft.id });
      expect(afterFailure.processing_status).toBe(
        VideoProcessingStatus.UPLOADING,
      );
      expect(afterFailure.upload_id).toBe(draft.upload_id);
      await expect(jobsFor(draft.id)).resolves.toHaveLength(0);

      // The multipart upload was already completed by the failed attempt.
      send.mockRestore();
      await videosService.completeUpload(userId, draft.public_id);

      const jobs = await jobsFor(draft.id);
      expect(jobs).toHaveLength(1);
      await boss.deleteJob(
        QUEUE_NAMES.VIDEO_PROCESSING,
        jobs.map((job) => job.id),
      );
      await storageService.deleteObject(draft.storage_key);
    });
  });

  describe('playback and download URLs', () => {
    const OBJECT_SIZE = 4096;

    const createReadyVideo = async (userId: string, channelId: string) => {
      const id = randomUUID();
      const video = {
        id,
        public_id: generatePublicId(),
        channel_id: channelId,
        original_filename: 'My Clip.mp4',
        content_type: 'video/mp4',
        size_bytes: OBJECT_SIZE,
        storage_key: `videos/${id}/original`,
        processing_status: VideoProcessingStatus.READY,
        processed_at: new Date(),
      };
      await dataSource.getRepository(Video).insert(video);
      await storageService.putObject(
        video.storage_key,
        randomBytes(OBJECT_SIZE),
        'video/mp4',
      );
      return { ...video, userId };
    };

    it('should return a playback URL that answers a Range request with 206', async () => {
      const { userId, channelId } = await seedUserWithChannel();
      const video = await createReadyVideo(userId, channelId);

      const { url } = await videosService.getPlaybackUrl(
        userId,
        video.public_id,
      );
      const response = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
      await response.arrayBuffer();

      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe(
        `bytes 0-1023/${OBJECT_SIZE}`,
      );
      expect(response.headers.get('content-type')).toBe('video/mp4');
      await storageService.deleteObject(video.storage_key);
    });

    it('should return a download URL whose response is an attachment with the original filename', async () => {
      const { userId, channelId } = await seedUserWithChannel();
      const video = await createReadyVideo(userId, channelId);

      const { url } = await videosService.getDownloadUrl(
        userId,
        video.public_id,
      );
      const response = await fetch(url);
      await response.arrayBuffer();

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toMatch(
        /^attachment; filename="My Clip\.mp4"/,
      );
      await storageService.deleteObject(video.storage_key);
    });
  });
});
