import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { MultipartUploadNotFoundError } from '../../storage/storage.errors';
import { StorageService } from '../../storage/storage.service';
import { Video } from '../../videos/entities/video.entity';
import {
  VideoFailureReason,
  VideoProcessingStatus,
} from '../../videos/videos.constants';
import {
  UPLOAD_ABANDONED_AFTER_MS,
  UPLOAD_RECONCILE_BATCH_SIZE,
} from '../worker.constants';

/**
 * Consumes the hourly `video-upload-reconcile` job (TD-05): drafts left in
 * `uploading` for more than 24 hours become `failed` with UPLOAD_INCOMPLETE
 * and their multipart upload is aborted, freeing the stored parts.
 */
@Injectable()
export class UploadReconciliationHandler {
  private readonly logger = new Logger(UploadReconciliationHandler.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
  ) {}

  async handle(): Promise<void> {
    const cutoff = new Date(Date.now() - UPLOAD_ABANDONED_AFTER_MS);
    let reconciled = 0;
    const abortFailures: string[] = [];

    // Each draft leaves `uploading` once handled, so the next query returns
    // the remaining ones.
    for (;;) {
      const drafts = await this.videoRepository.find({
        where: {
          processing_status: VideoProcessingStatus.UPLOADING,
          updated_at: LessThan(cutoff),
        },
        order: { updated_at: 'ASC' },
        take: UPLOAD_RECONCILE_BATCH_SIZE,
      });
      if (drafts.length === 0) {
        break;
      }
      for (const draft of drafts) {
        if (!(await this.failDraft(draft))) {
          continue;
        }
        reconciled++;
        if (draft.upload_id && !(await this.abortUpload(draft))) {
          abortFailures.push(draft.id);
        }
      }
    }

    this.logger.log(
      `Upload reconciliation: ${reconciled} abandoned draft(s) failed`,
    );
    if (abortFailures.length > 0) {
      // The videos are already failed; failing the job surfaces the leftover
      // multipart uploads (the storage's stale-upload cleanup is the backstop).
      throw new Error(
        `Could not abort the multipart upload of video(s) ${abortFailures.join(', ')}`,
      );
    }
  }

  /**
   * Conditional `uploading → failed`, done before the abort so a concurrent
   * upload complete cannot move the draft to processing afterwards.
   */
  private async failDraft(draft: Video): Promise<boolean> {
    const result = await this.videoRepository.update(
      { id: draft.id, processing_status: VideoProcessingStatus.UPLOADING },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_reason: VideoFailureReason.UPLOAD_INCOMPLETE,
        upload_id: null,
      },
    );
    return result.affected === 1;
  }

  private async abortUpload(draft: Video): Promise<boolean> {
    try {
      await this.storage.abortMultipartUpload(
        draft.storage_key,
        draft.upload_id!,
      );
      return true;
    } catch (error) {
      if (error instanceof MultipartUploadNotFoundError) {
        return true; // already gone (aborted or cleaned by the storage)
      }
      // Background job: log and keep sweeping the other drafts.
      this.logger.error(
        `Failed to abort multipart upload of video ${draft.id}`,
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
  }
}
