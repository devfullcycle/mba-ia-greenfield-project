import { QueryFailedError, Repository } from 'typeorm';
import {
  ChannelNotFoundException,
  VideoNotFoundException,
  VideoSizeMismatchException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideoProcessingProducer } from './video-processing.queue';
import { VideoUploadsService } from './video-uploads.service';

const MiB = 1024 * 1024;
const config = {
  uploadPartSizeBytes: 100 * MiB,
  uploadUrlExpirationSeconds: 21600,
  playbackUrlExpirationSeconds: 3600,
  processingAttempts: 3,
};
const app = { port: 3000, nodeEnv: 'test', url: 'http://localhost:3000' };

function makeChannel(userId = 'user-1'): Channel {
  return Object.assign(new Channel(), {
    id: 'channel-1',
    name: 'owner',
    nickname: 'owner',
    user_id: userId,
  });
}

function makeVideo(overrides: Partial<Video> = {}): Video {
  return Object.assign(new Video(), {
    id: 'video-1',
    channel_id: 'channel-1',
    channel: makeChannel(),
    slug: 'abcdefghijk',
    title: 'My video',
    status: VideoStatus.DRAFT,
    original_filename: 'clip.mp4',
    content_type: 'video/mp4',
    size_bytes: 250 * MiB,
    storage_key: 'videos/video-1/original.mp4',
    upload_id: 'upload-1',
    thumbnail_key: null,
    duration_seconds: null,
    metadata: null,
    processing_error: null,
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  });
}

function slugCollision(): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
    detail: 'Key (slug)=(abc) already exists.',
  });
}

describe('VideoUploadsService', () => {
  let repo: Record<string, jest.Mock>;
  let channels: { findByUserId: jest.Mock };
  let storage: Record<string, jest.Mock>;
  let producer: { enqueue: jest.Mock };
  let service: VideoUploadsService;

  beforeEach(() => {
    repo = {
      create: jest.fn((data: Partial<Video>) =>
        Object.assign(new Video(), data),
      ),
      save: jest.fn((v: Video) => Promise.resolve(v)),
      exists: jest.fn().mockResolvedValue(false),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    channels = { findByUserId: jest.fn().mockResolvedValue(makeChannel()) };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      presignUploadPart: jest.fn((_k: string, _u: string, n: number) =>
        Promise.resolve(`https://s3/part/${n}`),
      ),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      listUploadedParts: jest.fn(),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      getObjectSize: jest.fn(),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    producer = { enqueue: jest.fn().mockResolvedValue(undefined) };
    service = new VideoUploadsService(
      repo as unknown as Repository<Video>,
      channels as unknown as ChannelsService,
      storage as unknown as StorageService,
      producer as unknown as VideoProcessingProducer,
      config,
      app,
    );
  });

  describe('initiate', () => {
    const dto = {
      title: 'My video',
      file_name: 'clip.mov',
      file_size: 250 * MiB,
      content_type: 'video/quicktime' as const,
    };

    it('creates a draft and returns one presigned URL per part', async () => {
      const result = await service.initiate('user-1', dto);

      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(result.slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(result.upload.part_count).toBe(3);
      expect(result.upload.parts.map((p) => p.part_number)).toEqual([1, 2, 3]);
      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/[0-9a-f-]{36}\/original\.mov$/),
        'video/quicktime',
      );
      expect(result).not.toHaveProperty('upload_id');
      expect(result).not.toHaveProperty('storage_key');
    });

    it('plans 103 parts of 100 MiB for a 10 GiB file', async () => {
      const result = await service.initiate('user-1', {
        ...dto,
        file_size: 10 * 1024 * MiB,
      });

      expect(result.upload.part_size).toBe(100 * MiB);
      expect(result.upload.part_count).toBe(103);
      expect(result.upload.parts).toHaveLength(103);
    });

    it('throws ChannelNotFoundException when the user has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(service.initiate('user-1', dto)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('regenerates the slug when the pre-check finds it taken', async () => {
      repo.exists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await service.initiate('user-1', dto);

      expect(repo.exists).toHaveBeenCalledTimes(2);
      expect(repo.save).toHaveBeenCalledTimes(1);
    });

    it('retries the insert when a concurrent insert took the slug', async () => {
      repo.save
        .mockRejectedValueOnce(slugCollision())
        .mockImplementationOnce((v: Video) => Promise.resolve(v));

      const result = await service.initiate('user-1', dto);

      expect(repo.save).toHaveBeenCalledTimes(2);
      expect(result.status).toBe(VideoStatus.DRAFT);
    });

    it('aborts the multipart upload when the insert fails (compensation)', async () => {
      repo.save.mockRejectedValue(new Error('db down'));

      await expect(service.initiate('user-1', dto)).rejects.toThrow('db down');
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringContaining('videos/'),
        'upload-1',
      );
    });
  });

  describe('getUploadStatus', () => {
    it('returns uploaded parts and signs only the missing ones', async () => {
      repo.findOne.mockResolvedValue(makeVideo());
      storage.listUploadedParts.mockResolvedValue([
        { partNumber: 2, etag: '"e2"', size: 100 * MiB },
      ]);

      const result = await service.getUploadStatus('user-1', 'abcdefghijk');

      expect(result.part_count).toBe(3);
      expect(result.uploaded_parts).toEqual([
        { part_number: 2, etag: '"e2"', size: 100 * MiB },
      ]);
      expect(result.parts.map((p) => p.part_number)).toEqual([1, 3]);
    });

    it('hides videos of other users behind VideoNotFoundException', async () => {
      repo.findOne.mockResolvedValue(makeVideo());

      await expect(
        service.getUploadStatus('intruder', 'abcdefghijk'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('rejects when the upload is no longer in progress', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.getUploadStatus('user-1', 'abcdefghijk'),
      ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
    });
  });

  describe('complete', () => {
    const dto = {
      parts: [
        { part_number: 2, etag: '"e2"' },
        { part_number: 1, etag: '"e1"' },
      ],
    };

    it('completes the upload, marks processing and enqueues the job', async () => {
      const video = makeVideo();
      repo.findOne.mockResolvedValue(video);
      storage.getObjectSize.mockResolvedValue(video.size_bytes);

      const result = await service.complete('user-1', video.slug, dto);

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        video.storage_key,
        'upload-1',
        [
          { partNumber: 2, etag: '"e2"' },
          { partNumber: 1, etag: '"e1"' },
        ],
      );
      expect(repo.update).toHaveBeenCalledWith(video.id, {
        status: VideoStatus.PROCESSING,
        upload_id: null,
      });
      expect(producer.enqueue).toHaveBeenCalledWith(video.id);
      expect(result.status).toBe(VideoStatus.PROCESSING);
    });

    it('marks the video failed and deletes the object on size mismatch', async () => {
      const video = makeVideo();
      repo.findOne.mockResolvedValue(video);
      storage.getObjectSize.mockResolvedValue(video.size_bytes - 1);

      await expect(
        service.complete('user-1', video.slug, dto),
      ).rejects.toBeInstanceOf(VideoSizeMismatchException);
      expect(storage.deleteObject).toHaveBeenCalledWith(video.storage_key);
      expect(repo.update).toHaveBeenCalledWith(
        video.id,
        expect.objectContaining({ status: VideoStatus.FAILED }),
      );
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('re-enqueues without touching storage when already processing', async () => {
      const video = makeVideo({
        status: VideoStatus.PROCESSING,
        upload_id: null,
      });
      repo.findOne.mockResolvedValue(video);

      const result = await service.complete('user-1', video.slug, dto);

      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(producer.enqueue).toHaveBeenCalledWith(video.id);
      expect(result.status).toBe(VideoStatus.PROCESSING);
    });

    it.each([VideoStatus.READY, VideoStatus.FAILED])(
      'rejects completion of a %s video',
      async (status) => {
        repo.findOne.mockResolvedValue(makeVideo({ status, upload_id: null }));

        await expect(
          service.complete('user-1', 'abcdefghijk', dto),
        ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
      },
    );
  });
});
