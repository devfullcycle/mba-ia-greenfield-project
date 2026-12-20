import { Logger, Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import {
  PG_BOSS,
  PG_BOSS_APPLICATION_NAME,
  QUEUE_DEFINITIONS,
} from './queue.constants';
import { QueueService } from './queue.service';

const logger = new Logger('QueueModule');

async function createPgBoss(
  db: ConfigType<typeof databaseConfig>,
  queue: ConfigType<typeof queueConfig>,
): Promise<PgBoss> {
  const boss = new PgBoss({
    host: db.host,
    port: db.port,
    user: db.username,
    password: db.password,
    database: db.name,
    schema: queue.schema,
    application_name: PG_BOSS_APPLICATION_NAME,
  });
  // pg-boss emits background errors (maintenance, supervision) as events;
  // without a listener Node treats them as unhandled.
  boss.on('error', (error) => logger.error(error));

  await boss.start();
  try {
    await ensureQueues(boss);
  } catch (error) {
    // Close the pool opened by start() before failing the bootstrap.
    await boss.stop({ graceful: false });
    throw error;
  }
  return boss;
}

async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const { name, options } of QUEUE_DEFINITIONS) {
    if (!(await boss.getQueue(name))) {
      await boss.createQueue(name, options);
    } else if (Object.keys(options).length > 0) {
      // Keeps an existing queue in sync with the declared options;
      // pg-boss rejects an update with no properties.
      await boss.updateQueue(name, options);
    }
  }
}

@Module({
  // Partial registration: the queue namespace is owned by this module, so the
  // API, the worker and every test module get it without loading it themselves.
  imports: [ConfigModule.forFeature(queueConfig)],
  providers: [
    {
      provide: PG_BOSS,
      inject: [databaseConfig.KEY, queueConfig.KEY],
      useFactory: createPgBoss,
    },
    QueueService,
  ],
  exports: [QueueService],
})
export class QueueModule {}
