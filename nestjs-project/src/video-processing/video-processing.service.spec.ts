import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { testVideoConfig } from '../test/video-test.helpers';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import { FfmpegService } from './ffmpeg.service';
import {
  thumbnailOffsetSeconds,
  VideoProcessingService,
} from './video-processing.service';

describe('thumbnailOffsetSeconds', () => {
  it('uses 10% of the duration for short videos', () => {
    expect(thumbnailOffsetSeconds(3)).toBeCloseTo(0.3);
  });

  it('never goes past 10 seconds for long videos', () => {
    expect(thumbnailOffsetSeconds(3600)).toBe(10);
  });
});

describe('VideoProcessingService', () => {
  let repository: jest.Mocked<Pick<Repository<Video>, 'findOneBy' | 'update'>>;
  let storage: jest.Mocked<
    Pick<StorageService, 'presignInternalGet' | 'putObject'>
  >;
  let ffmpeg: jest.Mocked<Pick<FfmpegService, 'probe' | 'extractFrame'>>;
  let service: VideoProcessingService;

  const video = {
    id: 'video-id',
    status: VideoStatus.PROCESSING,
    storage_key: 'videos/video-id/original.mp4',
  } as Video;

  beforeEach(() => {
    repository = { findOneBy: jest.fn(), update: jest.fn() };
    storage = {
      presignInternalGet: jest.fn().mockResolvedValue('http://signed'),
      putObject: jest.fn(),
    };
    ffmpeg = {
      probe: jest.fn().mockResolvedValue({
        durationSeconds: 120,
        metadata: { width: 1920, height: 1080 },
      }),
      extractFrame: jest.fn().mockResolvedValue(Buffer.from([0xff, 0xd8])),
    };
    service = new VideoProcessingService(
      repository as unknown as Repository<Video>,
      storage as unknown as StorageService,
      ffmpeg as unknown as FfmpegService,
      testVideoConfig,
    );
  });

  it('ignores a video that no longer exists', async () => {
    repository.findOneBy.mockResolvedValue(null);
    await service.process('video-id');
    expect(ffmpeg.probe).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  it.each([VideoStatus.READY, VideoStatus.FAILED, VideoStatus.DRAFT])(
    'is a no-op for a video in status %s (idempotent redelivery)',
    async (status) => {
      repository.findOneBy.mockResolvedValue({ ...video, status } as Video);
      await service.process('video-id');
      expect(ffmpeg.probe).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    },
  );

  it('probes, stores the thumbnail and marks the video ready', async () => {
    repository.findOneBy.mockResolvedValue(video);

    await service.process('video-id');

    expect(ffmpeg.extractFrame).toHaveBeenCalledWith('http://signed', 10);
    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/video-id/thumbnail.jpg',
      expect.any(Buffer),
      'image/jpeg',
    );
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'video-id', status: VideoStatus.PROCESSING },
      expect.objectContaining({
        status: VideoStatus.READY,
        duration_seconds: 120,
        thumbnail_key: 'videos/video-id/thumbnail.jpg',
        processed_at: expect.any(Date) as Date,
      }),
    );
  });

  it('does not touch the row when probing fails', async () => {
    repository.findOneBy.mockResolvedValue(video);
    ffmpeg.probe.mockRejectedValue(new Error('network'));

    await expect(service.process('video-id')).rejects.toThrow('network');
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('markFailed only moves a processing video to failed, truncating the message', async () => {
    await service.markFailed('video-id', 'x'.repeat(5000));
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'video-id', status: VideoStatus.PROCESSING },
      expect.objectContaining({
        status: VideoStatus.FAILED,
        processing_error: 'x'.repeat(1000),
      }),
    );
  });
});
