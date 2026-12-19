import { BullModule } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';

/**
 * Root BullMQ connection shared by the API (producer) and the worker
 * (consumer). The prefix isolates environments/test runs on the same Redis.
 */
export const BullRootModule = BullModule.forRootAsync({
  inject: [queueConfig.KEY],
  useFactory: (config: ConfigType<typeof queueConfig>) => ({
    connection: { host: config.host, port: config.port },
    prefix: config.prefix,
  }),
});
