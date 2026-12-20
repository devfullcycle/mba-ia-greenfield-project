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
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CreateUploadDto } from './dto/create-upload.dto';
import { SignPartsDto } from './dto/sign-parts.dto';
import { SignPartsResponseDto } from './dto/sign-parts-response.dto';
import { SignedUrlResponseDto } from './dto/signed-url-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { UploadInitResponseDto } from './dto/upload-init-response.dto';
import { VideosService } from './videos.service';

// The global throttler (10 req/min) protects the auth endpoints; it would
// block status polling (TD-12) and part signing during long uploads.
@SkipThrottle()
@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post('uploads')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Validates the declared file, creates the draft video in the caller channel and opens the multipart upload in storage.',
  })
  @ApiBody({ type: CreateUploadDto })
  @ApiResponse({
    status: 201,
    description: 'Draft created; upload the parts next',
    type: UploadInitResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'File larger than 10 GiB (FILE_TOO_LARGE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 415,
    description:
      'Format outside video/mp4 (.mp4) and video/webm (.webm) (UNSUPPORTED_FORMAT)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async initUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateUploadDto,
  ): Promise<UploadInitResponseDto> {
    return this.videosService.initUpload(user.sub, dto);
  }

  @Post(':public_id/upload/parts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign upload URLs for video parts',
    description:
      'Returns presigned PUT URLs (valid for 1 hour) for the requested parts of a draft that is still uploading. Part bytes go straight to storage.',
  })
  @ApiParam({ name: 'public_id', description: 'Public id of the video' })
  @ApiBody({ type: SignPartsDto })
  @ApiResponse({
    status: 200,
    description: 'Presigned part URLs',
    type: SignPartsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed, including part numbers outside 1..part_count',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is no longer uploading (VIDEO_NOT_UPLOADING)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async signParts(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
    @Body() dto: SignPartsDto,
  ): Promise<SignPartsResponseDto> {
    return this.videosService.signParts(user.sub, publicId, dto);
  }

  @Post(':public_id/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Finalize a video upload',
    description:
      'Completes the multipart upload, verifies the stored object and, in one transaction, moves the video to processing and enqueues its processing job.',
  })
  @ApiParam({ name: 'public_id', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'Upload finalized; processing started',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'Video is no longer uploading (VIDEO_NOT_UPLOADING) or parts are missing (UPLOAD_INCOMPLETE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description:
      'Stored object larger than allowed or different from the declared size (FILE_TOO_LARGE); the object is deleted',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(user.sub, publicId);
  }

  @Get(':public_id')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Returns the processing state and metadata of a video owned by the caller; clients poll it while the video is uploading or processing.',
  })
  @ApiParam({ name: 'public_id', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'The video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getVideo(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideo(user.sub, publicId);
  }

  @Get(':public_id/playback')
  @ApiOperation({
    summary: 'Get a playback URL',
    description:
      'Returns a presigned URL (valid for 2 hours) for progressive playback; the storage answers Range requests with 206 Partial Content.',
  })
  @ApiParam({ name: 'public_id', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'Presigned playback URL',
    type: SignedUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getPlaybackUrl(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<SignedUrlResponseDto> {
    return this.videosService.getPlaybackUrl(user.sub, publicId);
  }

  @Get(':public_id/download')
  @ApiOperation({
    summary: 'Get a download URL',
    description:
      'Returns a presigned URL (valid for 15 minutes) that downloads the original file under its original filename.',
  })
  @ApiParam({ name: 'public_id', description: 'Public id of the video' })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    type: SignedUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<SignedUrlResponseDto> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }
}
