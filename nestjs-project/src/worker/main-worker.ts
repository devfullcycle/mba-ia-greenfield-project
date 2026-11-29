import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  // An application context has no HTTP server. enableShutdownHooks makes
  // SIGINT/SIGTERM call app.close(), so connections are released cleanly.
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Video worker started', 'VideoWorker');
}

bootstrap().catch((error: unknown) => {
  Logger.error('Video worker failed to start', error, 'VideoWorker');
  process.exit(1);
});
