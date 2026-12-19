import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { configModuleOptions } from './config/config-module.options';
import { TypeOrmRootModule } from './database/typeorm-root.module';
import { BullRootModule } from './queue/bull-root.module';
import { VideoProcessingModule } from './video-processing/video-processing.module';

/** Root module of the `video-worker` process: no HTTP layer (TD-04). */
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmRootModule,
    BullRootModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}
