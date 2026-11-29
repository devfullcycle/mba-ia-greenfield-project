import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ChannelsService } from '../channels/channels.service';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { InitUploadDto } from './dto/init-upload.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { PartUrlsDto } from './dto/part-urls.dto';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';
import type {
  CompleteUploadResult,
  InitUploadResult,
  PartUrlsResult,
  PlaybackUrlResult,
  VideoView,
} from './videos.types';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videosService: VideosService,
    private readonly channelsService: ChannelsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Registers the video as a draft owned by the caller channel and opens a multipart upload in the storage. Returns the public id and the part layout the client uses to send the file.',
  })
  @ApiResponse({
    status: 201,
    description: 'Upload started; the video is a draft',
    schema: {
      properties: {
        publicId: { type: 'string' },
        status: { type: 'string', enum: Object.values(VideoStatus) },
        partSizeBytes: { type: 'integer' },
        partCount: { type: 'integer' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed, or the declared size is above 10GB (UPLOAD_SIZE_EXCEEDED)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async initUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitUploadDto,
  ): Promise<InitUploadResult> {
    const channel = await this.channelsService.getByUserId(user.sub);
    return this.videosService.initUpload(channel.id, dto);
  }

  @Post(':publicId/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get presigned URLs for upload parts',
    description:
      'Returns one presigned PUT URL per requested part of a video in the uploading state. The URLs are signed for the public storage host so the client can send the file directly.',
  })
  @ApiParam({ name: 'publicId', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'Presigned URL for each requested part',
    schema: {
      properties: {
        parts: {
          type: 'array',
          items: {
            properties: {
              partNumber: { type: 'integer' },
              url: { type: 'string' },
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed, or a part number is outside 1..partCount (INVALID_PART_NUMBER)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in the uploading state (INVALID_VIDEO_STATE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getPartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: PartUrlsDto,
  ): Promise<PartUrlsResult> {
    const channel = await this.channelsService.getByUserId(user.sub);
    return this.videosService.getPartUrls(
      channel.id,
      publicId,
      dto.partNumbers,
    );
  }

  @Post(':publicId/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Finishes the multipart upload in the storage, checks the stored size against the declared size, and queues the video for processing. A size mismatch marks the video as failed.',
  })
  @ApiParam({ name: 'publicId', description: 'Public id of the video' })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; processing is queued',
    schema: {
      properties: {
        publicId: { type: 'string' },
        status: { type: 'string', enum: Object.values(VideoStatus) },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed (empty parts or a part without an etag)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in the uploading state (INVALID_VIDEO_STATE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'The stored object size differs from the declared size (UPLOAD_SIZE_MISMATCH); the video is marked as failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResult> {
    const channel = await this.channelsService.getByUserId(user.sub);
    return this.videosService.completeUpload(channel.id, publicId, dto.parts);
  }

  @Get(':publicId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the state of a video',
    description:
      'Returns the status, duration, metadata and a presigned thumbnail URL of a video owned by the caller. Duration, metadata and thumbnail are null until the processing ends.',
  })
  @ApiParam({ name: 'publicId', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'State of the video',
    schema: {
      properties: {
        publicId: { type: 'string' },
        status: { type: 'string', enum: Object.values(VideoStatus) },
        durationSeconds: { type: 'number', nullable: true },
        metadata: { type: 'object', nullable: true },
        thumbnailUrl: { type: 'string', nullable: true },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getVideo(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoView> {
    const channel = await this.channelsService.getByUserId(user.sub);
    return this.videosService.getVideo(channel.id, publicId);
  }

  @Get(':publicId/stream-url')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a presigned URL to stream a video',
    description:
      'Returns a presigned GET URL for the original file. The storage serves it with HTTP Range, so the player does not download the whole file. The URL expires; the client asks for a new one during long playback.',
  })
  @ApiParam({ name: 'publicId', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'Presigned URL with Range support',
    schema: {
      properties: {
        url: { type: 'string' },
        expiresInSeconds: { type: 'integer' },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not processed yet (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getStreamUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<PlaybackUrlResult> {
    const channel = await this.channelsService.getByUserId(user.sub);
    return this.videosService.getStreamUrl(channel.id, publicId);
  }

  @Get(':publicId/download-url')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a presigned URL to download a video',
    description:
      'Returns a presigned GET URL for the original file. The storage answers it with `Content-Disposition: attachment`, so the browser saves the file instead of playing it.',
  })
  @ApiParam({ name: 'publicId', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'Presigned URL with Content-Disposition: attachment',
    schema: {
      properties: {
        url: { type: 'string' },
        expiresInSeconds: { type: 'integer' },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not processed yet (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<PlaybackUrlResult> {
    const channel = await this.channelsService.getByUserId(user.sub);
    return this.videosService.getDownloadUrl(channel.id, publicId);
  }
}
