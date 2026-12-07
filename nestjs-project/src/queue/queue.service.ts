import {
  Inject,
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import type { EntityManager } from 'typeorm';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import { createPgBossDbAdapter } from './pg-boss-db.adapter';
import { VIDEO_PROCESS_QUEUE, VideoProcessJobData } from './queue.constants';

export interface EnqueueOptions {
  /** Manager bound to the caller's transaction; the job joins it. */
  manager?: EntityManager;
}

@Injectable()
export class QueueService implements OnModuleInit, OnApplicationShutdown {
  private readonly boss: PgBoss;

  constructor(
    @Inject(databaseConfig.KEY)
    dbConfig: ConfigType<typeof databaseConfig>,
    @Inject(queueConfig.KEY)
    private readonly config: ConfigType<typeof queueConfig>,
  ) {
    this.boss = new PgBoss({
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.username,
      password: dbConfig.password,
      database: dbConfig.name,
      schema: config.schema,
      // Producer only: the worker process owns supervision and maintenance.
      supervise: false,
      schedule: false,
    });
    this.boss.on('error', () => undefined);
  }

  async onModuleInit(): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(VIDEO_PROCESS_QUEUE, {
      policy: 'exclusive',
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.boss.stop({ graceful: false });
  }

  async enqueueVideoProcessing(
    videoId: string,
    { manager }: EnqueueOptions = {},
  ): Promise<string | null> {
    const data: VideoProcessJobData = { videoId };
    return this.boss.send(VIDEO_PROCESS_QUEUE, data, {
      singletonKey: videoId,
      retryLimit: this.config.retryLimit,
      retryBackoff: this.config.retryBackoff,
      expireInSeconds: this.config.expireInSeconds,
      ...(manager && { db: createPgBossDbAdapter(manager) }),
    });
  }
}
