import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  InvalidUploadStateException,
  UploadNotCompleteException,
  UnsupportedVideoFormatException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { QueueService } from '../queue/queue.service';
import { sourceKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { CreateVideoDto } from './dto/create-video.dto';
import { SignUploadDto } from './dto/sign-upload.dto';
import { UploadCompletionResponseDto } from './dto/upload-completion.response.dto';
import { UploadSignatureResponseDto } from './dto/upload-signature.response.dto';
import { VideoResponseDto } from './dto/video.response.dto';
import { VideoUrlResponseDto } from './dto/video-url.response.dto';
import { VideoUploadResponseDto } from './dto/video-upload.response.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  ALLOWED_VIDEO_CONTENT_TYPES,
  MAX_TITLE_LENGTH,
  PG_UNIQUE_VIOLATION,
  ProcessingStatus,
  PUBLIC_ID_MAX_ATTEMPTS,
  UploadOperation,
} from './videos.constants';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepository: Repository<Channel>,
    private readonly storage: StorageService,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
    private readonly queue: QueueService,
    private readonly dataSource: DataSource,
  ) {}

  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    if (dto.size_bytes > this.config.maxVideoSizeBytes) {
      throw new VideoTooLargeException();
    }
    if (!ALLOWED_VIDEO_CONTENT_TYPES.includes(dto.content_type)) {
      throw new UnsupportedVideoFormatException();
    }

    const channel = await this.channelRepository.findOneByOrFail({
      user_id: userId,
    });

    const video = await this.insertWithUniquePublicId({
      channel_id: channel.id,
      title: titleFromFilename(dto.filename),
      original_filename: dto.filename,
      content_type: dto.content_type,
      size_bytes: String(dto.size_bytes),
    });

    try {
      video.upload_id = await this.storage.createMultipartUpload(
        sourceKey(video.id),
        dto.content_type,
      );
      await this.videoRepository.update(video.id, {
        upload_id: video.upload_id,
      });
    } catch (error) {
      await this.videoRepository.delete(video.id);
      throw error;
    }

    return {
      public_id: video.public_id,
      processing_status: video.processing_status,
      publication_status: video.publication_status,
      part_size_bytes: this.config.partSizeBytes,
      total_parts: Math.ceil(dto.size_bytes / this.config.partSizeBytes),
    };
  }

  async findOwnedByPublicId(publicId: string, userId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  async signUploadOperation(
    publicId: string,
    userId: string,
    dto: SignUploadDto,
  ): Promise<UploadSignatureResponseDto> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (
      video.processing_status !== ProcessingStatus.PENDING_UPLOAD ||
      !video.upload_id
    ) {
      throw new InvalidUploadStateException();
    }

    const key = sourceKey(video.id);
    const uploadId = video.upload_id;
    let url: string;
    let method: UploadSignatureResponseDto['method'];

    switch (dto.operation) {
      case UploadOperation.UPLOAD_PART: {
        const totalParts = Math.ceil(
          Number(video.size_bytes) / this.config.partSizeBytes,
        );
        const partNumber = dto.part_number as number;
        if (partNumber > totalParts) {
          throw new BadRequestException(
            `part_number must be between 1 and ${totalParts}`,
          );
        }
        url = await this.storage.presignUploadPart(key, uploadId, partNumber);
        method = 'PUT';
        break;
      }
      case UploadOperation.LIST_PARTS:
        url = await this.storage.presignListParts(key, uploadId);
        method = 'GET';
        break;
      case UploadOperation.COMPLETE:
        url = await this.storage.presignCompleteMultipartUpload(key, uploadId);
        method = 'POST';
        break;
      case UploadOperation.ABORT:
        url = await this.storage.presignAbortMultipartUpload(key, uploadId);
        method = 'DELETE';
        break;
    }

    return {
      url,
      method,
      expires_at: new Date(
        Date.now() + this.config.uploadUrlExpirationSeconds * 1000,
      ).toISOString(),
    };
  }

  async completeUpload(
    publicId: string,
    userId: string,
  ): Promise<UploadCompletionResponseDto> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (video.processing_status !== ProcessingStatus.PENDING_UPLOAD) {
      throw new InvalidUploadStateException();
    }

    const object = await this.storage.headObject(sourceKey(video.id));
    if (!object || object.size !== Number(video.size_bytes)) {
      throw new UploadNotCompleteException();
    }

    await this.dataSource.transaction(async (manager) => {
      // Conditional update: a concurrent completion loses the race here.
      const { affected } = await manager.update(
        Video,
        { id: video.id, processing_status: ProcessingStatus.PENDING_UPLOAD },
        { processing_status: ProcessingStatus.UPLOADED, upload_id: null },
      );
      if (!affected) throw new InvalidUploadStateException();
      await this.queue.enqueueVideoProcessing(video.id, { manager });
    });

    return {
      public_id: video.public_id,
      processing_status: ProcessingStatus.UPLOADED,
    };
  }

  async getOwnedVideo(
    publicId: string,
    userId: string,
  ): Promise<VideoResponseDto> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    const thumbnailUrl = video.thumbnail_key
      ? await this.storage.presignGet(video.thumbnail_key)
      : null;

    return {
      public_id: video.public_id,
      title: video.title,
      processing_status: video.processing_status,
      publication_status: video.publication_status,
      size_bytes: Number(video.size_bytes),
      duration_seconds: toNumberOrNull(video.duration_seconds),
      width: video.width,
      height: video.height,
      video_codec: video.video_codec,
      audio_codec: video.audio_codec,
      bitrate: toNumberOrNull(video.bitrate),
      container: video.container,
      thumbnail_url: thumbnailUrl,
      failure_reason: video.failure_reason,
      created_at: video.created_at.toISOString(),
    };
  }

  async getPlaybackUrl(
    publicId: string,
    userId: string,
  ): Promise<VideoUrlResponseDto> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (video.processing_status !== ProcessingStatus.READY) {
      throw new VideoNotReadyException();
    }

    return {
      url: await this.storage.presignGet(sourceKey(video.id)),
      expires_at: new Date(
        Date.now() + this.config.playbackUrlExpirationSeconds * 1000,
      ).toISOString(),
    };
  }

  async getDownloadUrl(
    publicId: string,
    userId: string,
  ): Promise<VideoUrlResponseDto> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (video.processing_status !== ProcessingStatus.READY) {
      throw new VideoNotReadyException();
    }

    return {
      url: await this.storage.presignGet(sourceKey(video.id), {
        downloadFilename: video.original_filename,
      }),
      expires_at: new Date(
        Date.now() + this.config.playbackUrlExpirationSeconds * 1000,
      ).toISOString(),
    };
  }

  private async insertWithUniquePublicId(
    data: Pick<
      Video,
      | 'channel_id'
      | 'title'
      | 'original_filename'
      | 'content_type'
      | 'size_bytes'
    >,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            ...data,
            public_id: generatePublicId(),
          }),
        );
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= PUBLIC_ID_MAX_ATTEMPTS) {
          throw error;
        }
      }
    }
  }
}

function toNumberOrNull(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function titleFromFilename(filename: string): string {
  const withoutExtension = filename.replace(/\.[^./\\]+$/, '').trim();
  return (withoutExtension || filename).slice(0, MAX_TITLE_LENGTH);
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const code =
    (error as { code?: string }).code ??
    (error.driverError as { code?: string } | undefined)?.code;
  return code === PG_UNIQUE_VIOLATION;
}
