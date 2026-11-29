import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { CleanupService } from './cleanup.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';

const ONE_HOUR = 60 * 60 * 1000;
const MIN_AGE = 24 * ONE_HOUR;
const NOW = new Date('2026-11-29T12:00:00Z');
const hoursAgo = (hours: number): Date =>
  new Date(NOW.getTime() - hours * ONE_HOUR);

function buildVideo(overrides: Partial<Video>): Video {
  return {
    id: 'id-1',
    public_id: 'abc',
    status: VideoStatus.FAILED,
    storage_key: 'videos/abc/original',
    thumbnail_key: null,
    upload_id: null,
    ...overrides,
  } as Video;
}

describe('CleanupService', () => {
  let service: CleanupService;
  let repository: { find: jest.Mock; delete: jest.Mock };
  let queue: { add: jest.Mock };
  let storage: {
    listMultipartUploads: jest.Mock;
    abortMultipartUpload: jest.Mock;
    deleteObject: jest.Mock;
  };

  beforeEach(async () => {
    repository = {
      find: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    queue = { add: jest.fn().mockResolvedValue(undefined) };
    storage = {
      listMultipartUploads: jest.fn().mockResolvedValue([]),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };

    const module = await Test.createTestingModule({
      providers: [
        CleanupService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
        {
          provide: queueConfig.KEY,
          useValue: {
            redisHost: 'redis',
            redisPort: 6379,
            cleanupIntervalMs: ONE_HOUR,
            cleanupMinAgeMs: MIN_AGE,
          },
        },
      ],
    }).compile();

    service = module.get(CleanupService);
  });

  describe('multipart uploads', () => {
    it('aborts only the uploads older than the minimum age', async () => {
      storage.listMultipartUploads.mockResolvedValue([
        {
          key: 'videos/old/original',
          uploadId: 'u-old',
          initiated: hoursAgo(25),
        },
        {
          key: 'videos/new/original',
          uploadId: 'u-new',
          initiated: hoursAgo(2),
        },
        {
          key: 'videos/edge/original',
          uploadId: 'u-edge',
          initiated: hoursAgo(24),
        },
      ]);

      const result = await service.run(NOW);

      expect(storage.listMultipartUploads).toHaveBeenCalledWith('videos/');
      expect(storage.abortMultipartUpload).toHaveBeenCalledTimes(1);
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/old/original',
        'u-old',
      );
      expect(result.abortedUploads).toBe(1);
    });

    it('keeps going when one abort fails', async () => {
      storage.listMultipartUploads.mockResolvedValue([
        { key: 'videos/a/original', uploadId: 'u-a', initiated: hoursAgo(30) },
        { key: 'videos/b/original', uploadId: 'u-b', initiated: hoursAgo(30) },
      ]);
      storage.abortMultipartUpload
        .mockRejectedValueOnce(new Error('NoSuchUpload'))
        .mockResolvedValueOnce(undefined);

      const result = await service.run(NOW);

      expect(storage.abortMultipartUpload).toHaveBeenCalledTimes(2);
      expect(result.abortedUploads).toBe(1);
    });
  });

  describe('videos', () => {
    it('looks for failed videos by update time and uploading ones by creation time', async () => {
      await service.run(NOW);

      const [query] = repository.find.mock.calls[0] as [
        {
          where: {
            status: VideoStatus;
            updated_at?: unknown;
            created_at?: unknown;
          }[];
        },
      ];
      expect(query.where).toHaveLength(2);
      expect(query.where[0].status).toBe(VideoStatus.FAILED);
      expect(query.where[0].updated_at).toBeDefined();
      expect(query.where[1].status).toBe(VideoStatus.UPLOADING);
      expect(query.where[1].created_at).toBeDefined();
    });

    it('deletes the objects and then the row of each stale video', async () => {
      repository.find.mockResolvedValueOnce([
        buildVideo({ thumbnail_key: 'videos/abc/thumbnail.jpg' }),
        buildVideo({
          id: 'id-2',
          public_id: 'def',
          status: VideoStatus.UPLOADING,
          storage_key: 'videos/def/original',
        }),
      ]);

      const result = await service.run(NOW);

      expect(storage.deleteObject).toHaveBeenCalledWith('videos/abc/original');
      expect(storage.deleteObject).toHaveBeenCalledWith(
        'videos/abc/thumbnail.jpg',
      );
      expect(storage.deleteObject).toHaveBeenCalledWith('videos/def/original');
      expect(storage.deleteObject).toHaveBeenCalledTimes(3);
      expect(repository.delete).toHaveBeenCalledWith({ id: 'id-1' });
      expect(repository.delete).toHaveBeenCalledWith({ id: 'id-2' });
      expect(result.removedVideos).toBe(2);
    });

    it('keeps the row when deleting its object fails, so the next run retries', async () => {
      repository.find.mockResolvedValueOnce([buildVideo({})]);
      storage.deleteObject.mockRejectedValue(new Error('storage unreachable'));

      const result = await service.run(NOW);

      expect(repository.delete).not.toHaveBeenCalled();
      expect(result.removedVideos).toBe(0);
    });

    it('does nothing when there is nothing stale', async () => {
      const result = await service.run(NOW);

      expect(storage.deleteObject).not.toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
      expect(result).toEqual({
        abortedUploads: 0,
        removedVideos: 0,
        requeuedVideos: 0,
      });
    });
  });

  describe('stalled uploads', () => {
    it('looks for uploaded videos older than the minimum age', async () => {
      await service.run(NOW);

      const [query] = repository.find.mock.calls[1] as [
        { where: { status: VideoStatus; updated_at?: unknown } },
      ];
      expect(query.where.status).toBe(VideoStatus.UPLOADED);
      expect(query.where.updated_at).toBeDefined();
    });

    it('queues video.process once per stalled video with a fixed job id', async () => {
      repository.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          buildVideo({ id: 'id-9', status: VideoStatus.UPLOADED }),
        ]);

      const result = await service.run(NOW);

      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledWith(
        'video.process',
        { videoId: 'id-9' },
        { jobId: 'video-process-id-9' },
      );
      expect(result.requeuedVideos).toBe(1);
    });

    it('keeps going when queuing one video fails', async () => {
      repository.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          buildVideo({ id: 'id-1', status: VideoStatus.UPLOADED }),
          buildVideo({ id: 'id-2', status: VideoStatus.UPLOADED }),
        ]);
      queue.add
        .mockRejectedValueOnce(new Error('redis down'))
        .mockResolvedValueOnce(undefined);

      const result = await service.run(NOW);

      expect(queue.add).toHaveBeenCalledTimes(2);
      expect(result.requeuedVideos).toBe(1);
    });
  });
});
