import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import appConfig from '../config/app.config';
import videoConfig from '../config/video.config';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  VideoNotFoundException,
  VideoSizeMismatchException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import type { CompleteUploadDto } from './dto/complete-upload.dto';
import type {
  CreateVideoResponseDto,
  PresignedPartDto,
  UploadStatusDto,
} from './dto/upload-plan.dto';
import type { VideoResponseDto } from './dto/video-response.dto';
import { Video } from './entities/video.entity';
import { VideoProcessingProducer } from './video-processing.queue';
import { toVideoResponse } from './video-response.mapper';
import { generateVideoSlug } from './video-slug.util';
import { VideoStatus } from './video-status.enum';
import { videoOriginalKey } from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_SLUG_ATTEMPTS = 5;

function isSlugUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const e = err as QueryFailedError & { code?: string; detail?: string };
  return (
    e.code === PG_UNIQUE_VIOLATION &&
    typeof e.detail === 'string' &&
    e.detail.includes('slug')
  );
}

/**
 * Upload orchestration (TD-02): the API only signs URLs and drives the S3
 * multipart lifecycle — file bytes go straight from the client to storage.
 */
@Injectable()
export class VideoUploadsService {
  private readonly logger = new Logger(VideoUploadsService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly processingProducer: VideoProcessingProducer,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
    @Inject(appConfig.KEY)
    private readonly app: ConfigType<typeof appConfig>,
  ) {}

  async initiate(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();

    const id = randomUUID();
    const storageKey = videoOriginalKey(id, dto.content_type);
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      dto.content_type,
    );

    let video: Video;
    try {
      video = await this.insertDraft({
        id,
        channel_id: channel.id,
        title: dto.title,
        original_filename: dto.file_name,
        content_type: dto.content_type,
        size_bytes: dto.file_size,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (err) {
      // Compensation: do not leave an orphan multipart upload behind
      await this.storageService
        .abortMultipartUpload(storageKey, uploadId)
        .catch((abortErr: unknown) =>
          this.logger.error(
            `Failed to abort multipart upload ${uploadId}`,
            abortErr as Error,
          ),
        );
      throw err;
    }
    video.channel = channel;

    const partCount = this.partCount(video.size_bytes);
    const parts = await this.signParts(
      video,
      Array.from({ length: partCount }, (_, i) => i + 1),
    );

    return {
      ...toVideoResponse(video, this.app.url),
      upload: {
        part_size: this.config.uploadPartSizeBytes,
        part_count: partCount,
        expires_at: this.expiresAt(),
        parts,
      },
    };
  }

  async getUploadStatus(
    userId: string,
    slug: string,
  ): Promise<UploadStatusDto> {
    const video = await this.findOwnedVideo(userId, slug);
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadNotInProgressException();
    }

    const uploaded = await this.storageService.listUploadedParts(
      video.storage_key,
      video.upload_id,
    );
    const uploadedNumbers = new Set(uploaded.map((p) => p.partNumber));
    const partCount = this.partCount(video.size_bytes);
    const missing = Array.from({ length: partCount }, (_, i) => i + 1).filter(
      (n) => !uploadedNumbers.has(n),
    );

    return {
      part_size: this.config.uploadPartSizeBytes,
      part_count: partCount,
      expires_at: this.expiresAt(),
      uploaded_parts: uploaded.map((p) => ({
        part_number: p.partNumber,
        etag: p.etag,
        size: p.size,
      })),
      parts: await this.signParts(video, missing),
    };
  }

  async complete(
    userId: string,
    slug: string,
    dto: CompleteUploadDto,
  ): Promise<VideoResponseDto> {
    const video = await this.findOwnedVideo(userId, slug);

    if (video.status === VideoStatus.PROCESSING) {
      // Client retry (e.g. lost response or failed enqueue): re-publish;
      // the job id deduplicates it if it is still in the queue (TD-08).
      await this.processingProducer.enqueue(video.id);
      return toVideoResponse(video, this.app.url);
    }
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadNotInProgressException();
    }

    await this.storageService.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      dto.parts.map((p) => ({ partNumber: p.part_number, etag: p.etag })),
    );

    const actualSize = await this.storageService.getObjectSize(
      video.storage_key,
    );
    if (actualSize !== video.size_bytes) {
      await this.storageService.deleteObject(video.storage_key);
      await this.videoRepository.update(video.id, {
        status: VideoStatus.FAILED,
        upload_id: null,
        processing_error: `Uploaded size ${actualSize} does not match declared size ${video.size_bytes}`,
      });
      throw new VideoSizeMismatchException();
    }

    await this.videoRepository.update(video.id, {
      status: VideoStatus.PROCESSING,
      upload_id: null,
    });
    video.status = VideoStatus.PROCESSING;
    video.upload_id = null;

    await this.processingProducer.enqueue(video.id);
    return toVideoResponse(video, this.app.url);
  }

  private async findOwnedVideo(userId: string, slug: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { slug },
      relations: { channel: true },
    });
    // Non-owners get 404 so other users' uploads cannot be probed
    if (!video || video.channel.user_id !== userId) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private async insertDraft(data: Partial<Video>): Promise<Video> {
    for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
      const slug = await this.generateFreeSlug();
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            ...data,
            slug,
            status: VideoStatus.DRAFT,
          }),
        );
      } catch (err) {
        // Concurrent insert took the slug between pre-check and save — retry
        if (!isSlugUniqueViolation(err) || attempt === MAX_SLUG_ATTEMPTS) {
          throw err;
        }
      }
    }
    throw new Error('Unreachable: slug retry loop exhausted');
  }

  private async generateFreeSlug(): Promise<string> {
    for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
      const slug = generateVideoSlug();
      const taken = await this.videoRepository.exists({ where: { slug } });
      if (!taken) return slug;
    }
    throw new Error('Could not generate a free video slug');
  }

  private partCount(sizeBytes: number): number {
    return Math.max(1, Math.ceil(sizeBytes / this.config.uploadPartSizeBytes));
  }

  private signParts(
    video: Video,
    partNumbers: number[],
  ): Promise<PresignedPartDto[]> {
    return Promise.all(
      partNumbers.map(async (partNumber) => ({
        part_number: partNumber,
        url: await this.storageService.presignUploadPart(
          video.storage_key,
          video.upload_id!,
          partNumber,
          this.config.uploadUrlExpirationSeconds,
        ),
      })),
    );
  }

  private expiresAt(): string {
    return new Date(
      Date.now() + this.config.uploadUrlExpirationSeconds * 1000,
    ).toISOString();
  }
}
