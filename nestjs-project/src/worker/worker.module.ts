import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import { envValidationSchema } from '../config/env.validation';
import storageConfig from '../config/storage.config';
import { typeOrmOptionsFromConfig } from '../database/typeorm-options';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { UploadReconciliationHandler } from './handlers/upload-reconciliation.handler';
import { VideoProcessingDeadLetterHandler } from './handlers/video-processing-dlq.handler';
import { VideoProcessingHandler } from './handlers/video-processing.handler';
import { FfprobeService } from './media/ffprobe.service';
import { ProcessRunner } from './media/process-runner';
import { ThumbnailService } from './media/thumbnail.service';

/**
 * Root module of the video worker process (TD-07): database, storage and
 * pg-boss only — no controllers, guards or HTTP-only modules.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, storageConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: (dbConfig: ConfigType<typeof databaseConfig>) =>
        typeOrmOptionsFromConfig(dbConfig),
    }),
    // Channel and User are registered only so TypeORM can build the metadata
    // of the Video -> Channel -> User relations; the worker uses Video alone.
    TypeOrmModule.forFeature([Video, Channel, User]),
    StorageModule,
    QueueModule,
  ],
  providers: [
    ProcessRunner,
    FfprobeService,
    ThumbnailService,
    VideoProcessingHandler,
    VideoProcessingDeadLetterHandler,
    UploadReconciliationHandler,
  ],
})
export class WorkerModule {}
