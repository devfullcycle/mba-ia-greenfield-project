import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { CleanupService } from '../videos/cleanup.service';
import {
  VIDEO_CLEANUP_JOB_NAME,
  VIDEO_PROCESS_JOB_NAME,
} from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { buildThumbnailKey } from '../videos/videos.storage-keys';
import type { VideoProcessJobData } from '../videos/videos.types';
import { FfprobeService } from './media/ffprobe.service';
import { MediaProcessingError } from './media/media.errors';
import { ThumbnailService } from './media/thumbnail.service';

const UNKNOWN_FAILURE_REASON = 'PROCESSING_ERROR';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    private readonly videos: VideosService,
    private readonly storage: StorageService,
    private readonly ffprobe: FfprobeService,
    private readonly thumbnail: ThumbnailService,
    private readonly cleanup: CleanupService,
  ) {
    super();
  }

  /** One queue carries both jobs: `video.process` for a video, `video.cleanup` on a schedule. */
  async process(job: Job): Promise<void> {
    if (job.name === VIDEO_CLEANUP_JOB_NAME) {
      await this.cleanup.run();
      return;
    }
    await this.processVideo(job as Job<VideoProcessJobData>);
  }

  /**
   * Extracts the metadata and thumbnail of an uploaded video. The job is
   * at-least-once, so every step is safe to repeat: the thumbnail key is fixed
   * and a video already ready is skipped.
   */
  private async processVideo(job: Job<VideoProcessJobData>): Promise<void> {
    const video = await this.videos.startProcessing(job.data.videoId);
    if (video === null) {
      this.logger.log(`Video ${job.data.videoId} has nothing to process`);
      return;
    }

    const input = await this.storage.getInternalObjectUrl(video.storage_key);
    const probe = await this.ffprobe.probe(input);
    const frame = await this.thumbnail.extract(input, probe.durationSeconds);

    const thumbnailKey = buildThumbnailKey(video.public_id);
    await this.storage.putObject(thumbnailKey, frame, 'image/jpeg');

    await this.videos.completeProcessing(video.id, {
      durationSeconds: probe.durationSeconds,
      metadata: probe.metadata,
      thumbnailKey,
    });
  }

  /** Marks the video failed only after the last attempt; earlier failures are retried. */
  @OnWorkerEvent('failed')
  async onFailed(job: Job, error: Error): Promise<void> {
    if (job.name !== VIDEO_PROCESS_JOB_NAME) {
      // A failed cleanup run has no video to mark; the next scheduled run retries.
      this.logger.warn(`Job ${job.name} failed: ${error.message}`);
      return;
    }
    const data = job.data as VideoProcessJobData;
    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < maxAttempts) {
      return;
    }
    const reason =
      error instanceof MediaProcessingError
        ? error.code
        : UNKNOWN_FAILURE_REASON;
    this.logger.warn(
      `Video ${data.videoId} failed (${reason}): ${error.message}`,
    );
    await this.videos.failProcessing(data.videoId, reason);
  }
}
