import { randomUUID } from 'crypto';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Job } from 'pg-boss';
import type { VideoProcessingJobData } from '../../queue/queue.types';
import { StorageService } from '../../storage/storage.service';
import { Video } from '../../videos/entities/video.entity';
import {
  VideoFailureReason,
  VideoProcessingStatus,
  videoStorageKeys,
} from '../../videos/videos.constants';
import { FfprobeService } from '../media/ffprobe.service';
import { PermanentMediaError } from '../media/media.errors';
import type { MediaMetadata } from '../media/media.types';
import { ThumbnailService } from '../media/thumbnail.service';
import { SOURCE_URL_TTL_SECONDS } from '../worker.constants';
import { VideoProcessingHandler } from './video-processing.handler';

const SOURCE_URL =
  'http://minio:9000/bucket/videos/x/original?X-Amz-Signature=s';

const H264_AAC: MediaMetadata = {
  durationSeconds: 12.48,
  width: 1280,
  height: 720,
  videoCodec: 'h264',
  audioCodec: 'aac',
  containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
};

describe('VideoProcessingHandler', () => {
  let handler: VideoProcessingHandler;
  const repository = { findOneBy: jest.fn(), update: jest.fn() };
  const storage = { signGetObjectUrl: jest.fn() };
  const ffprobe = { probe: jest.fn() };
  const thumbnails = { generate: jest.fn() };

  const buildVideo = (overrides: Partial<Video> = {}): Video =>
    ({
      id: randomUUID(),
      content_type: 'video/mp4',
      storage_key: 'videos/x/original',
      processing_status: VideoProcessingStatus.PROCESSING,
      ...overrides,
    }) as Video;

  const buildJob = (videoId: string): Job<VideoProcessingJobData> =>
    ({
      id: randomUUID(),
      name: 'video-processing',
      data: { video_id: videoId },
      signal: new AbortController().signal,
    }) as Job<VideoProcessingJobData>;

  beforeEach(async () => {
    jest.resetAllMocks();
    storage.signGetObjectUrl.mockResolvedValue(SOURCE_URL);
    repository.update.mockResolvedValue({ affected: 1 });

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingHandler,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: FfprobeService, useValue: ffprobe },
        { provide: ThumbnailService, useValue: thumbnails },
      ],
    }).compile();
    handler = module.get(VideoProcessingHandler);
  });

  it('should mark a supported video ready with metadata and thumbnail', async () => {
    const video = buildVideo();
    const thumbnailKey = videoStorageKeys.thumbnail(video.id);
    repository.findOneBy.mockResolvedValue(video);
    ffprobe.probe.mockResolvedValue(H264_AAC);
    thumbnails.generate.mockResolvedValue(thumbnailKey);

    await handler.handle(buildJob(video.id));

    expect(storage.signGetObjectUrl).toHaveBeenCalledWith(video.storage_key, {
      expiresInSeconds: SOURCE_URL_TTL_SECONDS,
      audience: 'internal',
    });
    expect(thumbnails.generate).toHaveBeenCalledWith(
      video.id,
      SOURCE_URL,
      12.48,
      expect.any(AbortSignal),
    );
    expect(repository.update).toHaveBeenCalledWith(
      { id: video.id, processing_status: VideoProcessingStatus.PROCESSING },
      expect.objectContaining({
        processing_status: VideoProcessingStatus.READY,
        duration_seconds: 12.48,
        width: 1280,
        height: 720,
        video_codec: 'h264',
        audio_codec: 'aac',
        container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
        thumbnail_key: thumbnailKey,
        processed_at: expect.any(Date) as Date,
      }),
    );
  });

  describe('permanent errors', () => {
    it('should mark the video failed with UNSUPPORTED_FORMAT and complete the job', async () => {
      const video = buildVideo();
      repository.findOneBy.mockResolvedValue(video);
      ffprobe.probe.mockResolvedValue({ ...H264_AAC, videoCodec: 'hevc' });

      await expect(handler.handle(buildJob(video.id))).resolves.toBeUndefined();

      expect(repository.update).toHaveBeenCalledWith(
        { id: video.id, processing_status: VideoProcessingStatus.PROCESSING },
        {
          processing_status: VideoProcessingStatus.FAILED,
          failure_reason: VideoFailureReason.UNSUPPORTED_FORMAT,
        },
      );
      expect(thumbnails.generate).not.toHaveBeenCalled();
    });

    it('should mark the video failed with CORRUPT_FILE when the probe cannot read it', async () => {
      const video = buildVideo();
      repository.findOneBy.mockResolvedValue(video);
      ffprobe.probe.mockRejectedValue(
        new PermanentMediaError(VideoFailureReason.CORRUPT_FILE, 'unreadable'),
      );

      await expect(handler.handle(buildJob(video.id))).resolves.toBeUndefined();

      expect(repository.update).toHaveBeenCalledWith(
        { id: video.id, processing_status: VideoProcessingStatus.PROCESSING },
        {
          processing_status: VideoProcessingStatus.FAILED,
          failure_reason: VideoFailureReason.CORRUPT_FILE,
        },
      );
    });
  });

  describe('transient errors', () => {
    it('should rethrow a probe failure so the job is retried', async () => {
      const video = buildVideo();
      repository.findOneBy.mockResolvedValue(video);
      ffprobe.probe.mockRejectedValue(new Error('Server returned 5XX'));

      await expect(handler.handle(buildJob(video.id))).rejects.toThrow('5XX');

      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should rethrow a storage failure while storing the thumbnail', async () => {
      const video = buildVideo();
      repository.findOneBy.mockResolvedValue(video);
      ffprobe.probe.mockResolvedValue(H264_AAC);
      thumbnails.generate.mockRejectedValue(new Error('connect ECONNREFUSED'));

      await expect(handler.handle(buildJob(video.id))).rejects.toThrow(
        'ECONNREFUSED',
      );

      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  describe('idempotency', () => {
    it.each([
      VideoProcessingStatus.READY,
      VideoProcessingStatus.FAILED,
      VideoProcessingStatus.UPLOADING,
    ])('should complete without changes for a video in %s', async (status) => {
      const video = buildVideo({ processing_status: status });
      repository.findOneBy.mockResolvedValue(video);

      await expect(handler.handle(buildJob(video.id))).resolves.toBeUndefined();

      expect(ffprobe.probe).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should complete without changes when the video no longer exists', async () => {
      repository.findOneBy.mockResolvedValue(null);

      await expect(
        handler.handle(buildJob(randomUUID())),
      ).resolves.toBeUndefined();

      expect(repository.update).not.toHaveBeenCalled();
    });
  });
});
