import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { LessThan, Repository } from 'typeorm';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VIDEO_PROCESS_JOB_NAME, buildProcessJobId } from './videos.constants';
import type { VideoProcessJobData } from './videos.types';

const VIDEOS_KEY_PREFIX = 'videos/';

export interface CleanupResult {
  abortedUploads: number;
  removedVideos: number;
  requeuedVideos: number;
}

/**
 * Janitor for the upload flow. MinIO does not apply the S3 lifecycle rule that
 * aborts incomplete multipart uploads, so orphan parts would pile up; videos
 * that failed or never finished uploading would too.
 */
@Injectable()
export class CleanupService {
  private readonly logger = new Logger(CleanupService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<VideoProcessJobData>,
    @Inject(queueConfig.KEY)
    private readonly config: ConfigType<typeof queueConfig>,
  ) {}

  /**
   * Removes what is older than the minimum age. Safe to repeat: a second run
   * finds nothing left to remove. `now` exists so tests can move the clock.
   */
  async run(now: Date = new Date()): Promise<CleanupResult> {
    const cutoff = new Date(now.getTime() - this.config.cleanupMinAgeMs);
    const abortedUploads = await this.abortAbandonedUploads(cutoff);
    const removedVideos = await this.removeStaleVideos(cutoff);
    const requeuedVideos = await this.requeueStalledVideos(cutoff);
    this.logger.log(
      `Cleanup done: ${abortedUploads} uploads aborted, ${removedVideos} videos removed, ${requeuedVideos} videos requeued`,
    );
    return { abortedUploads, removedVideos, requeuedVideos };
  }

  /**
   * Aborts every multipart upload started before the cutoff, including the ones
   * with no video row (for example, left by a failed save).
   */
  private async abortAbandonedUploads(cutoff: Date): Promise<number> {
    const uploads = await this.storage.listMultipartUploads(VIDEOS_KEY_PREFIX);
    let aborted = 0;
    for (const upload of uploads) {
      if (!upload.initiated || upload.initiated >= cutoff) {
        continue;
      }
      try {
        await this.storage.abortMultipartUpload(upload.key, upload.uploadId);
        aborted += 1;
      } catch (error) {
        // The client may have completed the upload meanwhile. Keep going; a
        // later run retries whatever is still there.
        this.warn(`abort of ${upload.key}`, error);
      }
    }
    return aborted;
  }

  /**
   * Removes failed videos and uploads that never finished, with their objects.
   * Objects go first: if deleting one fails, the row stays and the next run
   * tries again instead of leaving objects nobody points to.
   */
  private async removeStaleVideos(cutoff: Date): Promise<number> {
    const stale = await this.videoRepository.find({
      where: [
        { status: VideoStatus.FAILED, updated_at: LessThan(cutoff) },
        { status: VideoStatus.UPLOADING, created_at: LessThan(cutoff) },
      ],
    });

    let removed = 0;
    for (const video of stale) {
      try {
        await this.storage.deleteObject(video.storage_key);
        if (video.thumbnail_key !== null) {
          await this.storage.deleteObject(video.thumbnail_key);
        }
        await this.videoRepository.delete({ id: video.id });
        removed += 1;
      } catch (error) {
        this.warn(`removal of video ${video.public_id}`, error);
      }
    }
    return removed;
  }

  /**
   * Queues the processing of videos left in `uploaded`: the upload finished but
   * the job was never queued (the enqueue failed after the save) or was lost.
   * The job id is fixed per video, so a video whose job still exists is not
   * queued twice, and the processing itself is idempotent.
   */
  private async requeueStalledVideos(cutoff: Date): Promise<number> {
    const stalled = await this.videoRepository.find({
      where: { status: VideoStatus.UPLOADED, updated_at: LessThan(cutoff) },
    });

    let requeued = 0;
    for (const video of stalled) {
      try {
        await this.processingQueue.add(
          VIDEO_PROCESS_JOB_NAME,
          { videoId: video.id },
          { jobId: buildProcessJobId(video.id) },
        );
        requeued += 1;
      } catch (error) {
        this.warn(`requeue of video ${video.public_id}`, error);
      }
    }
    return requeued;
  }

  private warn(what: string, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(`Cleanup skipped ${what}: ${reason}`);
  }
}
