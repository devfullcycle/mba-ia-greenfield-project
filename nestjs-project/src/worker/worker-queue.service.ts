import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Job, PgBoss } from 'pg-boss';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import {
  VIDEO_PROCESS_QUEUE,
  VIDEO_PROCESS_QUEUE_POLICY,
  VideoProcessJobData,
} from '../queue/queue.constants';
import { VideoProcessorService } from './video-processor.service';

/** Consumer of `video.process`; owns its own pg-boss connection. */
@Injectable()
export class WorkerQueueService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly boss: PgBoss;

  constructor(
    @Inject(databaseConfig.KEY)
    dbConfig: ConfigType<typeof databaseConfig>,
    @Inject(queueConfig.KEY)
    private readonly config: ConfigType<typeof queueConfig>,
    private readonly processor: VideoProcessorService,
  ) {
    // The worker process owns supervision and maintenance (defaults on).
    this.boss = new PgBoss({
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.username,
      password: dbConfig.password,
      database: dbConfig.name,
      schema: config.schema,
    });
    this.boss.on('error', () => undefined);
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(VIDEO_PROCESS_QUEUE, {
      policy: VIDEO_PROCESS_QUEUE_POLICY,
    });
    await this.boss.work<VideoProcessJobData>(VIDEO_PROCESS_QUEUE, (jobs) =>
      this.handle(jobs),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.boss.stop();
  }

  async handle(jobs: Job<VideoProcessJobData>[]): Promise<void> {
    for (const job of jobs) {
      await this.processor.process(job.data.videoId, {
        isLastAttempt: job.retryCount >= this.config.retryLimit,
      });
    }
  }
}
