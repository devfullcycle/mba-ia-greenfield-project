import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import {
  VIDEO_CLEANUP_JOB_NAME,
  VIDEO_CLEANUP_SCHEDULER_ID,
} from '../videos/videos.constants';

/** Registers the repeatable `video.cleanup` job when the worker starts. */
@Injectable()
export class CleanupScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE) private readonly queue: Queue,
    @Inject(queueConfig.KEY)
    private readonly config: ConfigType<typeof queueConfig>,
  ) {}

  /**
   * Upsert keeps one scheduler no matter how many times the worker restarts or
   * how many worker containers run; changing the interval updates it in place.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      VIDEO_CLEANUP_SCHEDULER_ID,
      { every: this.config.cleanupIntervalMs },
      { name: VIDEO_CLEANUP_JOB_NAME, data: {} },
    );
  }
}
