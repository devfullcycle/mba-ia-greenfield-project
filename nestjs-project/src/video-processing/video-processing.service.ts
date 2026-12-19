import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import { videoThumbnailKey } from '../videos/videos.constants';
import { FfmpegService } from './ffmpeg.service';

const THUMBNAIL_POSITION_RATIO = 0.1;
const THUMBNAIL_MAX_OFFSET_SECONDS = 10;
const PROCESSING_ERROR_MAX_LENGTH = 1000;

/** Frame used as thumbnail: 10% into the video, never later than 10s. */
export function thumbnailOffsetSeconds(durationSeconds: number): number {
  return Math.min(
    durationSeconds * THUMBNAIL_POSITION_RATIO,
    THUMBNAIL_MAX_OFFSET_SECONDS,
  );
}

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly ffmpegService: FfmpegService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  /**
   * Idempotent: a job for a missing video, or one no longer `processing`
   * (already ready/failed by a previous delivery), is acknowledged as a no-op.
   */
  async process(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Skipping video ${videoId}: ${video ? `status is ${video.status}` : 'not found'}`,
      );
      return;
    }

    const sourceUrl = await this.storageService.presignInternalGet(
      video.storage_key,
      this.config.playbackUrlExpirationSeconds,
    );
    const { durationSeconds, metadata } =
      await this.ffmpegService.probe(sourceUrl);
    const frame = await this.ffmpegService.extractFrame(
      sourceUrl,
      thumbnailOffsetSeconds(durationSeconds),
    );
    const thumbnailKey = videoThumbnailKey(video.id);
    await this.storageService.putObject(thumbnailKey, frame, 'image/jpeg');

    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: durationSeconds,
        metadata,
        thumbnail_key: thumbnailKey,
        processing_error: null,
        processed_at: new Date(),
      },
    );
    this.logger.log(
      `Video ${video.id} ready (${durationSeconds.toFixed(1)}s, ${metadata.width}x${metadata.height})`,
    );
  }

  /** Terminal failure: only a video still `processing` is moved to `failed`. */
  async markFailed(videoId: string, message: string): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.FAILED,
        processing_error: message.slice(0, PROCESSING_ERROR_MAX_LENGTH),
        processed_at: new Date(),
      },
    );
  }
}
