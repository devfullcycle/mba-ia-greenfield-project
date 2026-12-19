import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import {
  VIDEO_PROCESSING_QUEUE,
  type VideoProcessingJobData,
} from '../videos/video-processing.queue';
import { InvalidMediaError } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';

/** One video at a time per worker: FFmpeg is CPU/IO bound. */
const WORKER_CONCURRENCY = 1;

@Processor(VIDEO_PROCESSING_QUEUE, { concurrency: WORKER_CONCURRENCY })
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(private readonly processingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<VideoProcessingJobData>): Promise<void> {
    try {
      await this.processingService.process(job.data.videoId);
    } catch (err) {
      if (err instanceof InvalidMediaError) {
        // Bad input: skip the remaining attempts.
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<VideoProcessingJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    const isFinal =
      error instanceof UnrecoverableError ||
      error.name === 'UnrecoverableError' ||
      job.attemptsMade >= attempts;
    this.logger.warn(
      `Job ${job.id} for video ${job.data.videoId} failed (attempt ${job.attemptsMade}/${attempts}): ${error.message}`,
    );
    if (!isFinal) return;
    try {
      await this.processingService.markFailed(job.data.videoId, error.message);
    } catch (markError) {
      // Background event handler: nothing upstream can handle this.
      this.logger.error(
        `Could not mark video ${job.data.videoId} as failed: ${(markError as Error).message}`,
      );
    }
  }
}
