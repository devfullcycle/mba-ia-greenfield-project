import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'pg-boss';
import { Repository } from 'typeorm';
import type { VideoProcessingJobData } from '../../queue/queue.types';
import { StorageService } from '../../storage/storage.service';
import { Video } from '../../videos/entities/video.entity';
import {
  VideoFailureReason,
  VideoProcessingStatus,
} from '../../videos/videos.constants';
import { isSupportedMedia } from '../media/codec-allowlist';
import { FfprobeService } from '../media/ffprobe.service';
import { PermanentMediaError } from '../media/media.errors';
import type { MediaMetadata } from '../media/media.types';
import { ThumbnailService } from '../media/thumbnail.service';
import { SOURCE_URL_TTL_SECONDS } from '../worker.constants';

/**
 * Consumes `video-processing` (TD-11): probe, codec check and thumbnail, then
 * `processing → ready`. Permanent errors mark the video `failed` and complete
 * the job; any other error is rethrown so pg-boss retries it, and exhausted
 * retries go to the dead letter queue.
 */
@Injectable()
export class VideoProcessingHandler {
  private readonly logger = new Logger(VideoProcessingHandler.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly ffprobe: FfprobeService,
    private readonly thumbnails: ThumbnailService,
  ) {}

  async handle(job: Job<VideoProcessingJobData>): Promise<void> {
    const videoId = job.data.video_id;
    const video = await this.videoRepository.findOneBy({ id: videoId });
    // Idempotency: a redelivered job for a finished video is a no-op.
    if (video?.processing_status !== VideoProcessingStatus.PROCESSING) {
      this.logger.warn(
        `Skipping job ${job.id}: video ${videoId} is ${video?.processing_status ?? 'missing'}`,
      );
      return;
    }

    // TD-09: ffprobe/ffmpeg read byte ranges straight from storage.
    const sourceUrl = await this.storage.signGetObjectUrl(video.storage_key, {
      expiresInSeconds: SOURCE_URL_TTL_SECONDS,
      audience: 'internal',
    });

    let metadata: MediaMetadata;
    try {
      metadata = await this.ffprobe.probe(sourceUrl, job.signal);
      if (!isSupportedMedia(video.content_type, metadata)) {
        throw new PermanentMediaError(
          VideoFailureReason.UNSUPPORTED_FORMAT,
          `unsupported combination for ${video.content_type}: ${metadata.containerFormat} / ${metadata.videoCodec} / ${metadata.audioCodec ?? 'no audio'}`,
        );
      }
    } catch (error) {
      if (error instanceof PermanentMediaError) {
        await this.markFailed(videoId, error);
        return;
      }
      throw error;
    }

    const thumbnailKey = await this.thumbnails.generate(
      videoId,
      sourceUrl,
      metadata.durationSeconds,
      job.signal,
    );

    const result = await this.videoRepository.update(
      { id: videoId, processing_status: VideoProcessingStatus.PROCESSING },
      {
        processing_status: VideoProcessingStatus.READY,
        failure_reason: null,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        container_format: metadata.containerFormat,
        thumbnail_key: thumbnailKey,
        processed_at: new Date(),
      },
    );
    if (result.affected === 1) {
      this.logger.log(`Video ${videoId} is ready`);
    } else {
      this.logger.warn(
        `Video ${videoId} left processing while job ${job.id} ran; not marked ready`,
      );
    }
  }

  private async markFailed(
    videoId: string,
    error: PermanentMediaError,
  ): Promise<void> {
    this.logger.warn(
      `Video ${videoId} failed (${error.reason}): ${error.message}`,
    );
    await this.videoRepository.update(
      { id: videoId, processing_status: VideoProcessingStatus.PROCESSING },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_reason: error.reason,
      },
    );
  }
}
