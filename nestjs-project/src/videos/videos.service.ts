import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { customAlphabet } from 'nanoid';
import { Repository } from 'typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import {
  buildContentDisposition,
  buildDownloadFilename,
  sanitizeOriginalFileName,
} from './download-filename';
import { Video } from './entities/video.entity';
import {
  InvalidPartNumberException,
  InvalidVideoStateException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoUploadSizeExceededException,
} from './exceptions/video.exceptions';
import {
  MAX_UPLOAD_SIZE_BYTES,
  PUBLIC_ID_ALPHABET,
  buildProcessJobId,
  PLAYBACK_URL_EXPIRES_IN_SECONDS,
  PUBLIC_ID_LENGTH,
  UPLOAD_PART_SIZE_BYTES,
  VIDEO_PROCESS_JOB_NAME,
  VIDEO_STATUS_TRANSITIONS,
} from './videos.constants';
import { buildOriginalKey } from './videos.storage-keys';
import { VideoStatus } from './video-status.enum';
import type {
  CompleteUploadResult,
  CompletedPartInput,
  InitUploadInput,
  InitUploadResult,
  PartUrlsResult,
  PlaybackUrlResult,
  ProcessingResult,
  VideoProcessJobData,
  VideoView,
} from './videos.types';

const generatePublicId = customAlphabet(PUBLIC_ID_ALPHABET, PUBLIC_ID_LENGTH);

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<VideoProcessJobData>,
  ) {}

  /** Pre-registers the video as a draft and opens the multipart upload. */
  async initUpload(
    channelId: string,
    input: InitUploadInput,
  ): Promise<InitUploadResult> {
    if (input.sizeBytes > MAX_UPLOAD_SIZE_BYTES) {
      throw new VideoUploadSizeExceededException(MAX_UPLOAD_SIZE_BYTES);
    }

    const publicId = generatePublicId();
    const storageKey = buildOriginalKey(publicId);
    const uploadId = await this.storage.createMultipartUpload(
      storageKey,
      input.contentType,
    );

    try {
      await this.videoRepository.save(
        this.videoRepository.create({
          public_id: publicId,
          owner_id: channelId,
          status: VideoStatus.UPLOADING,
          storage_key: storageKey,
          upload_id: uploadId,
          declared_size_bytes: input.sizeBytes,
          original_filename: sanitizeOriginalFileName(input.fileName),
        }),
      );
    } catch (error) {
      // Compensation: without a saved video, the multipart upload would be orphaned.
      await this.storage.abortMultipartUpload(storageKey, uploadId);
      throw error;
    }

    return {
      publicId,
      status: VideoStatus.UPLOADING,
      partSizeBytes: UPLOAD_PART_SIZE_BYTES,
      partCount: countParts(input.sizeBytes),
    };
  }

  /** Returns one presigned PUT URL per requested part of an upload in progress. */
  async getPartUrls(
    channelId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<PartUrlsResult> {
    const video = await this.findOwnedVideo(channelId, publicId);
    this.assertStatus(video, VideoStatus.UPLOADING);

    const partCount = countParts(video.declared_size_bytes);
    for (const partNumber of partNumbers) {
      if (partNumber < 1 || partNumber > partCount) {
        throw new InvalidPartNumberException(partNumber, partCount);
      }
    }

    const uploadId = requireUploadId(video);
    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.getPartUploadUrl(
          video.storage_key,
          uploadId,
          partNumber,
        ),
      })),
    );
    return { parts };
  }

  /**
   * Finishes the multipart upload, checks the stored size against the declared
   * size, and queues the processing job. A size mismatch marks the video as failed.
   */
  async completeUpload(
    channelId: string,
    publicId: string,
    parts: CompletedPartInput[],
  ): Promise<CompleteUploadResult> {
    const video = await this.findOwnedVideo(channelId, publicId);
    this.assertStatus(video, VideoStatus.UPLOADING);
    const uploadId = requireUploadId(video);

    await this.storage.completeMultipartUpload(
      video.storage_key,
      uploadId,
      parts,
    );

    const stored = await this.storage.headObject(video.storage_key);
    if (stored?.contentLength !== video.declared_size_bytes) {
      await this.transition(video, VideoStatus.FAILED, 'UPLOAD_SIZE_MISMATCH');
      throw new UploadSizeMismatchException(
        video.declared_size_bytes,
        stored?.contentLength ?? null,
      );
    }

    const uploaded = await this.transition(video, VideoStatus.UPLOADED);
    await this.processingQueue.add(
      VIDEO_PROCESS_JOB_NAME,
      { videoId: uploaded.id },
      { jobId: buildProcessJobId(uploaded.id) },
    );

    return { publicId: uploaded.public_id, status: uploaded.status };
  }

  /**
   * Moves an uploaded video to processing. Returns null when there is nothing to
   * do (already ready, failed or still uploading), so a repeated job is a no-op.
   * A video already in processing is returned as-is: it is a retry after an
   * interrupted attempt.
   */
  async startProcessing(videoId: string): Promise<Video | null> {
    const video = await this.videoRepository.findOneByOrFail({ id: videoId });
    switch (video.status) {
      case VideoStatus.UPLOADED:
        return this.transition(video, VideoStatus.PROCESSING);
      case VideoStatus.PROCESSING:
        return video;
      default:
        return null;
    }
  }

  /** Stores the extraction results and marks the video ready. */
  async completeProcessing(
    videoId: string,
    result: ProcessingResult,
  ): Promise<Video> {
    const video = await this.videoRepository.findOneByOrFail({ id: videoId });
    video.duration_seconds = result.durationSeconds;
    video.metadata = result.metadata;
    video.thumbnail_key = result.thumbnailKey;
    return this.transition(video, VideoStatus.READY);
  }

  /**
   * Marks the video failed with the reason. Returns null if the video is already
   * terminal, so a late failure event cannot overwrite a ready video.
   */
  async failProcessing(videoId: string, reason: string): Promise<Video | null> {
    const video = await this.videoRepository.findOneByOrFail({ id: videoId });
    if (
      video.status === VideoStatus.READY ||
      video.status === VideoStatus.FAILED
    ) {
      return null;
    }
    return this.transition(video, VideoStatus.FAILED, reason);
  }

  /** Returns the state of an owned video, with a presigned URL for its thumbnail. */
  async getVideo(channelId: string, publicId: string): Promise<VideoView> {
    const video = await this.findOwnedVideo(channelId, publicId);
    const thumbnailUrl =
      video.thumbnail_key === null
        ? null
        : await this.storage.getObjectUrl(video.thumbnail_key, {
            expiresIn: PLAYBACK_URL_EXPIRES_IN_SECONDS,
          });
    return {
      publicId: video.public_id,
      status: video.status,
      durationSeconds: video.duration_seconds,
      metadata: video.metadata,
      thumbnailUrl,
    };
  }

  /** Presigned GET URL for playback. The storage serves it with HTTP Range. */
  async getStreamUrl(
    channelId: string,
    publicId: string,
  ): Promise<PlaybackUrlResult> {
    const video = await this.findReadyVideo(channelId, publicId);
    const url = await this.storage.getObjectUrl(video.storage_key, {
      expiresIn: PLAYBACK_URL_EXPIRES_IN_SECONDS,
    });
    return { url, expiresInSeconds: PLAYBACK_URL_EXPIRES_IN_SECONDS };
  }

  /** Presigned GET URL that makes the storage answer with `Content-Disposition: attachment`. */
  async getDownloadUrl(
    channelId: string,
    publicId: string,
  ): Promise<PlaybackUrlResult> {
    const video = await this.findReadyVideo(channelId, publicId);
    const url = await this.storage.getObjectUrl(video.storage_key, {
      expiresIn: PLAYBACK_URL_EXPIRES_IN_SECONDS,
      responseContentDisposition: buildContentDisposition(
        buildDownloadFilename(video.public_id, video.original_filename),
      ),
    });
    return { url, expiresInSeconds: PLAYBACK_URL_EXPIRES_IN_SECONDS };
  }

  private async findReadyVideo(
    channelId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.findOwnedVideo(channelId, publicId);
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException(video.status);
    }
    return video;
  }

  private async findOwnedVideo(
    channelId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, owner_id: channelId },
    });
    if (!video) {
      throw new VideoNotFoundException(publicId);
    }
    return video;
  }

  private assertStatus(video: Video, expected: VideoStatus): void {
    if (video.status !== expected) {
      throw new InvalidVideoStateException(video.status);
    }
  }

  private async transition(
    video: Video,
    to: VideoStatus,
    failureReason: string | null = null,
  ): Promise<Video> {
    if (!VIDEO_STATUS_TRANSITIONS[video.status].includes(to)) {
      throw new InvalidVideoStateException(video.status);
    }
    video.status = to;
    if (failureReason !== null) {
      video.failure_reason = failureReason;
    }
    return this.videoRepository.save(video);
  }
}

function countParts(sizeBytes: number): number {
  return Math.ceil(sizeBytes / UPLOAD_PART_SIZE_BYTES);
}

function requireUploadId(video: Video): string {
  if (video.upload_id === null) {
    throw new Error(
      `Video ${video.public_id} is uploading without an upload_id`,
    );
  }
  return video.upload_id;
}
