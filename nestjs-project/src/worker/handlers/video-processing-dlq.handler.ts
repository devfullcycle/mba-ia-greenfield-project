import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { JobWithMetadata } from 'pg-boss';
import { Repository } from 'typeorm';
import type { VideoProcessingJobData } from '../../queue/queue.types';
import { Video } from '../../videos/entities/video.entity';
import {
  VideoFailureReason,
  VideoProcessingStatus,
} from '../../videos/videos.constants';

/**
 * Consumes `video-processing-dlq` (TD-11): a processing job that exhausted
 * its retries leaves the video `failed` with PROCESSING_FAILED, so it never
 * stays stuck in `processing`. The original file is kept for an operator.
 */
@Injectable()
export class VideoProcessingDeadLetterHandler {
  private readonly logger = new Logger(VideoProcessingDeadLetterHandler.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  async handle(job: JobWithMetadata<VideoProcessingJobData>): Promise<void> {
    const videoId = job.data.video_id;
    this.logger.error(
      `Processing of video ${videoId} exhausted its retries (job ${job.sourceId}, ${job.sourceRetryCount} retries): ${JSON.stringify(job.sourceOutput)}`,
    );

    // Conditional transition: a video already ready/failed is left as is.
    const result = await this.videoRepository.update(
      { id: videoId, processing_status: VideoProcessingStatus.PROCESSING },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_reason: VideoFailureReason.PROCESSING_FAILED,
      },
    );
    if (result.affected !== 1) {
      this.logger.warn(
        `Video ${videoId} was not in processing; dead letter job ${job.id} left it unchanged`,
      );
    }
  }
}
