import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import videoConfig from '../config/video.config';

/** Events/Messages contract — queue `video-processing`, job `video.process`. */
export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_PROCESS_JOB = 'video.process';

export interface VideoProcessingJobData {
  videoId: string;
}

/** Custom job ids must not contain ':' (BullMQ key separator). */
export function videoProcessingJobId(videoId: string): string {
  return `video-${videoId}`;
}

const BACKOFF_DELAY_MS = 5000;
const FAILED_JOBS_TO_KEEP = 1000;

@Injectable()
export class VideoProcessingProducer {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<VideoProcessingJobData>,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      VIDEO_PROCESS_JOB,
      { videoId },
      {
        jobId: videoProcessingJobId(videoId),
        attempts: this.config.processingAttempts,
        backoff: { type: 'exponential', delay: BACKOFF_DELAY_MS },
        removeOnComplete: true,
        removeOnFail: FAILED_JOBS_TO_KEEP,
      },
    );
  }
}
