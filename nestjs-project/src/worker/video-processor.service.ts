import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { ProcessingStatus } from '../videos/videos.constants';
import {
  MediaToolError,
  UnsupportedMediaError,
} from './media/media-tools.errors';
import { MediaToolsService } from './media/media-tools.service';
import type { MediaMetadata } from './media/media-tools.types';

const THUMBNAIL_POSITION = 0.1;
const FAILURE_REASON_MAX = 255;

export interface ProcessOptions {
  /** True when pg-boss will not retry the job after this attempt. */
  isLastAttempt: boolean;
}

@Injectable()
export class VideoProcessorService {
  private readonly logger = new Logger(VideoProcessorService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly media: MediaToolsService,
  ) {}

  /**
   * Idempotent: a video already `ready` is skipped; metadata and thumbnail are
   * overwritten deterministically on a retry. Unsupported media ends the job
   * as `failed` without retries; transient errors are rethrown for pg-boss to
   * retry, and on the last attempt the video becomes `failed`.
   */
  async process(
    videoId: string,
    { isLastAttempt }: ProcessOptions,
  ): Promise<void> {
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video) {
      this.logger.warn(`Video ${videoId} not found; dropping job`);
      return;
    }
    if (video.processing_status === ProcessingStatus.READY) return;

    await this.videoRepository.update(videoId, {
      processing_status: ProcessingStatus.PROCESSING,
      failure_reason: null,
    });

    try {
      const url = await this.storage.presignGet(sourceKey(videoId));
      const { metadata, frame } = await this.analyze(url);

      const key = thumbnailKey(videoId);
      await this.storage.putObject(key, frame, 'image/jpeg');
      await this.videoRepository.update(videoId, {
        duration_seconds: String(metadata.durationSeconds),
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        bitrate: metadata.bitrate === null ? null : String(metadata.bitrate),
        container: metadata.container,
        thumbnail_key: key,
        processing_status: ProcessingStatus.READY,
      });
    } catch (error) {
      if (error instanceof UnsupportedMediaError) {
        await this.markFailed(videoId, error.message);
        return;
      }
      if (isLastAttempt) {
        await this.markFailed(
          videoId,
          `Processing failed: ${errorMessage(error)}`,
        );
      }
      throw error;
    }
  }

  /** Reads straight from the URL; falls back to a local copy when that fails. */
  private async analyze(
    url: string,
  ): Promise<{ metadata: MediaMetadata; frame: Buffer }> {
    try {
      return await this.run(url);
    } catch (error) {
      if (!(error instanceof MediaToolError)) throw error;
      this.logger.warn(
        `Direct read failed, using a local copy: ${error.message}`,
      );
      return this.media.withLocalCopy(url, (path) => this.run(path));
    }
  }

  private async run(
    source: string,
  ): Promise<{ metadata: MediaMetadata; frame: Buffer }> {
    const metadata = await this.media.probe(source);
    const frame = await this.media.extractFrame(
      source,
      metadata.durationSeconds * THUMBNAIL_POSITION,
    );
    return { metadata, frame };
  }

  private async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videoRepository.update(videoId, {
      processing_status: ProcessingStatus.FAILED,
      failure_reason: reason.slice(0, FAILURE_REASON_MAX),
    });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
