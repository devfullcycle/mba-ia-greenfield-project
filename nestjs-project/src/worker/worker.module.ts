import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { UsersModule } from '../users/users.module';
import { VideosModule } from '../videos/videos.module';
import { CleanupScheduler } from './cleanup.scheduler';
import { FfprobeService } from './media/ffprobe.service';
import { ThumbnailService } from './media/thumbnail.service';
import { VideoProcessingProcessor } from './video-processing.processor';

/**
 * Wiring for the video worker process. It has no HTTP server; it consumes the
 * processing queue with the same entities, config and services as the API.
 */
@Module({
  // Channel has a relation to User, so the User entity must be registered
  // here too. TypeORM autoLoadEntities only loads the entities of imported modules.
  imports: [CoreModule, StorageModule, QueueModule, UsersModule, VideosModule],
  providers: [
    VideoProcessingProcessor,
    CleanupScheduler,
    FfprobeService,
    ThumbnailService,
  ],
})
export class WorkerModule {}
