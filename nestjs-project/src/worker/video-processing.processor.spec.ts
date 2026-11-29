import type { Job } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import { VideosService } from '../videos/videos.service';
import { VideoStatus } from '../videos/video-status.enum';
import type { CleanupService } from '../videos/cleanup.service';
import type { VideoProcessJobData } from '../videos/videos.types';
import { MediaProcessingError } from './media/media.errors';
import { VideoProcessingProcessor } from './video-processing.processor';

const VIDEO_ID = '22222222-2222-4222-8222-222222222222';
const PUBLIC_ID = 'abcDEF12345';
const STORAGE_KEY = `videos/${PUBLIC_ID}/original`;
const INPUT_URL = 'http://minio:9000/streamtube-videos/original?sig=1';

function jobWith(attemptsMade: number, attempts = 3): Job<VideoProcessJobData> {
  return {
    name: 'video.process',
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<VideoProcessJobData>;
}

describe('VideoProcessingProcessor', () => {
  let videos: {
    startProcessing: jest.Mock;
    completeProcessing: jest.Mock;
    failProcessing: jest.Mock;
  };
  let storage: { getInternalObjectUrl: jest.Mock; putObject: jest.Mock };
  let ffprobe: { probe: jest.Mock };
  let thumbnail: { extract: jest.Mock };
  let cleanup: { run: jest.Mock };
  let processor: VideoProcessingProcessor;

  beforeEach(() => {
    videos = {
      startProcessing: jest.fn(),
      completeProcessing: jest.fn().mockResolvedValue({}),
      failProcessing: jest.fn().mockResolvedValue({}),
    };
    storage = {
      getInternalObjectUrl: jest.fn().mockResolvedValue(INPUT_URL),
      putObject: jest.fn().mockResolvedValue(undefined),
    };
    ffprobe = {
      probe: jest.fn().mockResolvedValue({
        durationSeconds: 12.5,
        metadata: { streams: [{ codec_type: 'video' }] },
      }),
    };
    thumbnail = { extract: jest.fn().mockResolvedValue(Buffer.from('jpeg')) };
    cleanup = {
      run: jest.fn().mockResolvedValue({ abortedUploads: 0, removedVideos: 0 }),
    };

    processor = new VideoProcessingProcessor(
      videos as unknown as VideosService,
      storage as unknown as StorageService,
      ffprobe,
      thumbnail,
      cleanup as unknown as CleanupService,
    );
  });

  describe('process', () => {
    it('extracts the metadata and thumbnail, then marks the video ready', async () => {
      videos.startProcessing.mockResolvedValue({
        id: VIDEO_ID,
        public_id: PUBLIC_ID,
        storage_key: STORAGE_KEY,
        status: VideoStatus.PROCESSING,
      });

      await processor.process(jobWith(0));

      expect(storage.getInternalObjectUrl).toHaveBeenCalledWith(STORAGE_KEY);
      expect(ffprobe.probe).toHaveBeenCalledWith(INPUT_URL);
      expect(thumbnail.extract).toHaveBeenCalledWith(INPUT_URL, 12.5);
      expect(storage.putObject).toHaveBeenCalledWith(
        `videos/${PUBLIC_ID}/thumbnail.jpg`,
        Buffer.from('jpeg'),
        'image/jpeg',
      );
      expect(videos.completeProcessing).toHaveBeenCalledWith(VIDEO_ID, {
        durationSeconds: 12.5,
        metadata: { streams: [{ codec_type: 'video' }] },
        thumbnailKey: `videos/${PUBLIC_ID}/thumbnail.jpg`,
      });
    });

    it('does nothing when the video is already ready or failed', async () => {
      videos.startProcessing.mockResolvedValue(null);

      await processor.process(jobWith(0));

      expect(ffprobe.probe).not.toHaveBeenCalled();
      expect(thumbnail.extract).not.toHaveBeenCalled();
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(videos.completeProcessing).not.toHaveBeenCalled();
    });

    it('propagates a media error so BullMQ retries the job', async () => {
      videos.startProcessing.mockResolvedValue({
        id: VIDEO_ID,
        public_id: PUBLIC_ID,
        storage_key: STORAGE_KEY,
        status: VideoStatus.PROCESSING,
      });
      ffprobe.probe.mockRejectedValue(
        new MediaProcessingError('NOT_A_VIDEO', 'no video'),
      );

      await expect(processor.process(jobWith(0))).rejects.toMatchObject({
        code: 'NOT_A_VIDEO',
      });
      expect(videos.completeProcessing).not.toHaveBeenCalled();
    });
  });

  describe('process (video.cleanup)', () => {
    it('runs the cleanup and does not touch any video', async () => {
      const job = { name: 'video.cleanup', data: {} } as unknown as Job;

      await processor.process(job);

      expect(cleanup.run).toHaveBeenCalledTimes(1);
      expect(videos.startProcessing).not.toHaveBeenCalled();
    });

    it('does not run the cleanup for a video job', async () => {
      videos.startProcessing.mockResolvedValue(null);

      await processor.process(jobWith(0));

      expect(cleanup.run).not.toHaveBeenCalled();
    });
  });

  describe('onFailed', () => {
    it('ignores a failed cleanup job instead of failing a video', async () => {
      const job = {
        name: 'video.cleanup',
        data: {},
        attemptsMade: 3,
        opts: { attempts: 3 },
      } as unknown as Job;

      await processor.onFailed(job, new Error('storage unreachable'));

      expect(videos.failProcessing).not.toHaveBeenCalled();
    });

    it('keeps the video as is while retries remain', async () => {
      await processor.onFailed(
        jobWith(1),
        new MediaProcessingError('NOT_A_VIDEO', 'no video'),
      );

      expect(videos.failProcessing).not.toHaveBeenCalled();
    });

    it('marks the video failed with the media error code on the last attempt', async () => {
      await processor.onFailed(
        jobWith(3),
        new MediaProcessingError('NOT_A_VIDEO', 'no video'),
      );

      expect(videos.failProcessing).toHaveBeenCalledWith(
        VIDEO_ID,
        'NOT_A_VIDEO',
      );
    });

    it('uses a generic reason for errors that are not media errors', async () => {
      await processor.onFailed(jobWith(3), new Error('storage unreachable'));

      expect(videos.failProcessing).toHaveBeenCalledWith(
        VIDEO_ID,
        'PROCESSING_ERROR',
      );
    });
  });
});
