import { Logger, type INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { QUEUE_NAMES } from './queue/queue.constants';
import { QueueService } from './queue/queue.service';
import type { VideoProcessingJobData } from './queue/queue.types';
import { UploadReconciliationHandler } from './worker/handlers/upload-reconciliation.handler';
import { VideoProcessingDeadLetterHandler } from './worker/handlers/video-processing-dlq.handler';
import { VideoProcessingHandler } from './worker/handlers/video-processing.handler';
import { UPLOAD_RECONCILE_CRON } from './worker/worker.constants';
import { WorkerModule } from './worker/worker.module';

/**
 * Subscribes each queue handler (pg-boss starts polling right away) and
 * creates or updates the reconciliation schedule.
 */
async function registerHandlers(app: INestApplicationContext): Promise<void> {
  const queue = app.get(QueueService);
  const videoProcessing = app.get(VideoProcessingHandler);
  const deadLetter = app.get(VideoProcessingDeadLetterHandler);
  const reconciliation = app.get(UploadReconciliationHandler);

  await queue.work<VideoProcessingJobData>(
    QUEUE_NAMES.VIDEO_PROCESSING,
    (job) => videoProcessing.handle(job),
  );
  await queue.workWithMetadata<VideoProcessingJobData>(
    QUEUE_NAMES.VIDEO_PROCESSING_DLQ,
    (job) => deadLetter.handle(job),
  );
  await queue.work(QUEUE_NAMES.VIDEO_UPLOAD_RECONCILE, () =>
    reconciliation.handle(),
  );
  await queue.schedule(
    QUEUE_NAMES.VIDEO_UPLOAD_RECONCILE,
    UPLOAD_RECONCILE_CRON,
  );
}

/**
 * Entrypoint of the video worker: a standalone application context with no
 * HTTP listener (TD-07). Shutdown hooks run onModuleDestroy on SIGTERM, which
 * stops pg-boss (waiting for active jobs) and closes the database and storage
 * clients.
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  await registerHandlers(app);
  new Logger('VideoWorker').log('Video worker started');
}
void bootstrap();
