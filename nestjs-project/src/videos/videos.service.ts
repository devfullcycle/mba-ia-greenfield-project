import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { QUEUE_NAMES } from '../queue/queue.constants';
import { QueueService } from '../queue/queue.service';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { UploadedPart } from '../storage/storage.types';
import type { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import type { CreateUploadDto } from './dto/create-upload.dto';
import type { SignedUrlResponseDto } from './dto/signed-url-response.dto';
import type { VideoResponseDto } from './dto/video-response.dto';
import { attachmentContentDisposition } from './content-disposition.util';
import type { SignPartsDto } from './dto/sign-parts.dto';
import type { SignPartsResponseDto } from './dto/sign-parts-response.dto';
import type { UploadInitResponseDto } from './dto/upload-init-response.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  ALLOWED_VIDEO_FORMATS,
  DOWNLOAD_URL_TTL_SECONDS,
  MAX_UPLOAD_SIZE_BYTES,
  PLAYBACK_URL_TTL_SECONDS,
  PUBLIC_ID_MAX_ATTEMPTS,
  PUBLIC_ID_PATTERN,
  THUMBNAIL_URL_TTL_SECONDS,
  UPLOAD_PART_SIZE_BYTES,
  UPLOAD_PART_URL_TTL_SECONDS,
  partCountFor,
  VideoProcessingStatus,
  videoStorageKeys,
} from './videos.constants';
import {
  FileTooLargeException,
  PartNumberOutOfRangeException,
  UnsupportedFormatException,
  UploadIncompleteException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoNotUploadingException,
} from './videos.exceptions';

const PG_UNIQUE_VIOLATION = '23505';

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, detail } = error.driverError as {
    code?: string;
    detail?: string;
  };
  return code === PG_UNIQUE_VIOLATION && !!detail?.includes('public_id');
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly queueService: QueueService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Starts an upload: validates the declared file, opens the multipart upload
   * in storage (the server owns the key and the upload ID) and creates the
   * draft video in the caller's channel.
   */
  async initUpload(
    userId: string,
    dto: CreateUploadDto,
  ): Promise<UploadInitResponseDto> {
    this.assertSupportedFormat(dto.filename, dto.content_type);
    if (dto.size_bytes > MAX_UPLOAD_SIZE_BYTES) {
      throw new FileTooLargeException();
    }

    const channel = await this.channelsService.findByUserIdOrFail(userId);
    const id = randomUUID();
    const storageKey = videoStorageKeys.original(id);
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      dto.content_type,
    );

    let publicId: string;
    try {
      publicId = await this.insertDraft({
        id,
        channel_id: channel.id,
        original_filename: dto.filename,
        content_type: dto.content_type,
        size_bytes: dto.size_bytes,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (error) {
      // No draft references the multipart upload: release it before failing.
      await this.storageService.abortMultipartUpload(storageKey, uploadId);
      throw error;
    }

    return {
      public_id: publicId,
      processing_status: VideoProcessingStatus.UPLOADING,
      part_size_bytes: UPLOAD_PART_SIZE_BYTES,
      part_count: partCountFor(dto.size_bytes),
    };
  }

  /**
   * Loads a video owned by the user. A malformed public_id, a missing video
   * and another user's video all answer VIDEO_NOT_FOUND, so the existence of
   * someone else's draft is not revealed.
   */
  async findOwnedOrFail(userId: string, publicId: string): Promise<Video> {
    if (!PUBLIC_ID_PATTERN.test(publicId)) {
      throw new VideoNotFoundException();
    }
    const video = await this.videoRepository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId })
      .getOne();
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  /** Presigned UploadPart URLs (client-facing host) for the requested parts. */
  async signParts(
    userId: string,
    publicId: string,
    dto: SignPartsDto,
  ): Promise<SignPartsResponseDto> {
    const video = await this.findOwnedOrFail(userId, publicId);
    if (
      video.processing_status !== VideoProcessingStatus.UPLOADING ||
      !video.upload_id
    ) {
      throw new VideoNotUploadingException();
    }
    const partCount = partCountFor(video.size_bytes);
    if (dto.part_numbers.some((n) => n > partCount)) {
      throw new PartNumberOutOfRangeException(partCount);
    }

    const expiresAt = new Date(
      Date.now() + UPLOAD_PART_URL_TTL_SECONDS * 1000,
    ).toISOString();
    const uploadId = video.upload_id;
    const parts = await Promise.all(
      dto.part_numbers.map(async (partNumber) => ({
        part_number: partNumber,
        url: await this.storageService.signUploadPartUrl(
          video.storage_key,
          uploadId,
          partNumber,
          UPLOAD_PART_URL_TTL_SECONDS,
        ),
        expires_at: expiresAt,
      })),
    );
    return { parts };
  }

  /**
   * Finalizes the upload: completes the multipart upload, checks the stored
   * object and, in one transaction, moves the video to `processing` and
   * enqueues its processing job.
   */
  async completeUpload(
    userId: string,
    publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwnedOrFail(userId, publicId);
    if (
      video.processing_status !== VideoProcessingStatus.UPLOADING ||
      !video.upload_id
    ) {
      throw new VideoNotUploadingException();
    }

    await this.completeStoredObject(video, video.upload_id);
    await this.startProcessing(video);

    return {
      public_id: video.public_id,
      processing_status: VideoProcessingStatus.PROCESSING,
    };
  }

  /** The video's state and metadata, polled by clients while it processes. */
  async getVideo(userId: string, publicId: string): Promise<VideoResponseDto> {
    const video = await this.findOwnedOrFail(userId, publicId);
    const thumbnailUrl = video.thumbnail_key
      ? await this.storageService.signGetObjectUrl(video.thumbnail_key, {
          audience: 'client',
          expiresInSeconds: THUMBNAIL_URL_TTL_SECONDS,
        })
      : null;

    return {
      public_id: video.public_id,
      original_filename: video.original_filename,
      content_type: video.content_type,
      size_bytes: video.size_bytes,
      processing_status: video.processing_status,
      failure_reason: video.failure_reason,
      duration_seconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      video_codec: video.video_codec,
      audio_codec: video.audio_codec,
      container_format: video.container_format,
      thumbnail_url: thumbnailUrl,
      created_at: video.created_at,
      processed_at: video.processed_at,
    };
  }

  /** Presigned URL for progressive playback; the storage serves Range requests. */
  async getPlaybackUrl(
    userId: string,
    publicId: string,
  ): Promise<SignedUrlResponseDto> {
    const video = await this.findReadyOwnedOrFail(userId, publicId);
    return this.signClientGet(video.storage_key, PLAYBACK_URL_TTL_SECONDS, {
      responseContentType: video.content_type,
    });
  }

  /** Presigned URL that downloads the original under its original filename. */
  async getDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<SignedUrlResponseDto> {
    const video = await this.findReadyOwnedOrFail(userId, publicId);
    return this.signClientGet(video.storage_key, DOWNLOAD_URL_TTL_SECONDS, {
      responseContentDisposition: attachmentContentDisposition(
        video.original_filename,
      ),
    });
  }

  private async findReadyOwnedOrFail(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.findOwnedOrFail(userId, publicId);
    if (video.processing_status !== VideoProcessingStatus.READY) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  private async signClientGet(
    key: string,
    expiresInSeconds: number,
    overrides: {
      responseContentType?: string;
      responseContentDisposition?: string;
    },
  ): Promise<SignedUrlResponseDto> {
    const expiresAt = new Date(
      Date.now() + expiresInSeconds * 1000,
    ).toISOString();
    const url = await this.storageService.signGetObjectUrl(key, {
      audience: 'client',
      expiresInSeconds,
      ...overrides,
    });
    return { url, expires_at: expiresAt };
  }

  /**
   * Completes the multipart upload and verifies the final object. When the
   * upload no longer exists because a previous finalize completed it and then
   * failed before committing, an object already stored with the declared size
   * is accepted, so the finalize can be retried.
   */
  private async completeStoredObject(
    video: Video,
    uploadId: string,
  ): Promise<void> {
    let parts: UploadedPart[];
    try {
      parts = await this.storageService.listParts(video.storage_key, uploadId);
    } catch (error) {
      if (!(error instanceof MultipartUploadNotFoundError)) throw error;
      const stored = await this.storageService.headObject(video.storage_key);
      if (stored?.contentLength === video.size_bytes) return;
      throw new UploadIncompleteException();
    }

    const partCount = partCountFor(video.size_bytes);
    const expected = parts.filter((part) => part.partNumber <= partCount);
    if (expected.length !== partCount) {
      throw new UploadIncompleteException();
    }
    await this.storageService.completeMultipartUpload(
      video.storage_key,
      uploadId,
      expected,
    );

    const stored = await this.storageService.headObject(video.storage_key);
    if (
      !stored ||
      stored.contentLength > MAX_UPLOAD_SIZE_BYTES ||
      stored.contentLength !== video.size_bytes
    ) {
      await this.storageService.deleteObject(video.storage_key);
      throw new FileTooLargeException();
    }
  }

  /** `uploading → processing` and the enqueue commit or roll back together. */
  private async startProcessing(video: Video): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const result = await queryRunner.manager.update(
        Video,
        { id: video.id, processing_status: VideoProcessingStatus.UPLOADING },
        {
          processing_status: VideoProcessingStatus.PROCESSING,
          upload_id: null,
        },
      );
      if (result.affected !== 1) {
        // A concurrent finalize got here first.
        throw new VideoNotUploadingException();
      }
      await this.queueService.sendInTransaction(
        QUEUE_NAMES.VIDEO_PROCESSING,
        { video_id: video.id },
        queryRunner,
      );
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  private assertSupportedFormat(filename: string, contentType: string): void {
    const expectedExtension = ALLOWED_VIDEO_FORMATS[contentType];
    if (
      !expectedExtension ||
      extname(filename).toLowerCase() !== expectedExtension
    ) {
      throw new UnsupportedFormatException();
    }
  }

  /** Inserts the draft, retrying with a new public_id on a collision. */
  private async insertDraft(
    draft: Omit<Partial<Video>, 'public_id'>,
  ): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      const publicId = generatePublicId();
      try {
        await this.videoRepository.insert({ ...draft, public_id: publicId });
        return publicId;
      } catch (error) {
        if (!isPublicIdCollision(error) || attempt >= PUBLIC_ID_MAX_ATTEMPTS) {
          throw error;
        }
      }
    }
  }
}
