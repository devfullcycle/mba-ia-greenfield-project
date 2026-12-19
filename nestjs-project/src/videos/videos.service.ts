import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import appConfig from '../config/app.config';
import videoConfig from '../config/video.config';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import type { VideoResponseDto } from './dto/video-response.dto';
import { Video } from './entities/video.entity';
import { toVideoResponse } from './video-response.mapper';
import { VideoStatus } from './video-status.enum';

export type VideoMediaKind = 'stream' | 'download' | 'thumbnail';

/**
 * Read side of videos (TD-07 access matrix): `ready` videos are public;
 * draft/processing/failed videos exist only for the owning channel's user.
 */
@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
    @Inject(appConfig.KEY)
    private readonly app: ConfigType<typeof appConfig>,
  ) {}

  async findForViewer(
    slug: string,
    viewerUserId?: string,
  ): Promise<VideoResponseDto> {
    const video = await this.findVisible(slug, viewerUserId);
    return toVideoResponse(video, this.app.url);
  }

  /** Short-lived presigned URL; the storage serves Range requests (206). */
  async getMediaUrl(
    slug: string,
    kind: VideoMediaKind,
    viewerUserId?: string,
  ): Promise<string> {
    const video = await this.findVisible(slug, viewerUserId);
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }
    const expiresIn = this.config.playbackUrlExpirationSeconds;

    switch (kind) {
      case 'stream':
        return this.storageService.presignPublicGet(video.storage_key, {
          expiresIn,
          contentType: video.content_type,
        });
      case 'download':
        return this.storageService.presignPublicGet(video.storage_key, {
          expiresIn,
          contentType: video.content_type,
          downloadFileName: video.original_filename,
        });
      case 'thumbnail':
        if (!video.thumbnail_key) throw new VideoNotFoundException();
        return this.storageService.presignPublicGet(video.thumbnail_key, {
          expiresIn,
          contentType: 'image/jpeg',
        });
    }
  }

  private async findVisible(
    slug: string,
    viewerUserId?: string,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { slug },
      relations: { channel: true },
    });
    if (!video) throw new VideoNotFoundException();

    const isOwner =
      viewerUserId !== undefined && video.channel.user_id === viewerUserId;
    if (video.status !== VideoStatus.READY && !isOwner) {
      throw new VideoNotFoundException();
    }
    return video;
  }
}
