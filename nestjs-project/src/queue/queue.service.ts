import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { Job, JobWithMetadata, PgBoss } from 'pg-boss';
import type { QueryRunner } from 'typeorm';
import { PG_BOSS, type QueueName } from './queue.constants';
import { queryRunnerDb } from './query-runner-db.adapter';

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);

  constructor(@Inject(PG_BOSS) private readonly boss: PgBoss) {}

  /**
   * Enqueues a job inside the caller's open transaction. The job becomes
   * visible only if that transaction commits.
   */
  async sendInTransaction(
    queue: QueueName,
    data: object,
    queryRunner: QueryRunner,
  ): Promise<string> {
    if (!queryRunner.isTransactionActive) {
      throw new Error(
        `sendInTransaction(${queue}) requires a QueryRunner with an active transaction`,
      );
    }
    const id = await this.boss.send(queue, data, {
      db: queryRunnerDb(queryRunner),
    });
    if (!id) {
      throw new Error(`pg-boss did not create a job in queue ${queue}`);
    }
    return id;
  }

  /**
   * Registers a handler that receives one job at a time. A handler that
   * resolves completes the job; one that throws fails it, and pg-boss retries
   * or dead-letters it according to the queue options.
   */
  async work<T extends object>(
    queue: QueueName,
    handler: (job: Job<T>) => Promise<void>,
  ): Promise<string> {
    return this.boss.work<T>(queue, async ([job]) => handler(job));
  }

  /**
   * Like `work`, but the job carries its metadata, including the `source*`
   * fields a dead letter job records about the job that failed.
   */
  async workWithMetadata<T extends object>(
    queue: QueueName,
    handler: (job: JobWithMetadata<T>) => Promise<void>,
  ): Promise<string> {
    return this.boss.work<T, void, { includeMetadata: true }>(
      queue,
      { includeMetadata: true },
      async ([job]) => handler(job),
    );
  }

  /**
   * Creates or updates the cron schedule that sends a job to `queue` (UTC).
   * Safe to call on every startup.
   */
  async schedule(queue: QueueName, cron: string): Promise<void> {
    await this.boss.schedule(queue, cron);
  }

  async onModuleDestroy(): Promise<void> {
    this.logger.log('Stopping pg-boss');
    await this.boss.stop();
  }
}
