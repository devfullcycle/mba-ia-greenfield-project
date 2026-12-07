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
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { SignUploadDto } from './dto/sign-upload.dto';
import { UploadSignatureResponseDto } from './dto/upload-signature.response.dto';
import { UploadCompletionResponseDto } from './dto/upload-completion.response.dto';
import { VideoResponseDto } from './dto/video.response.dto';
import { VideoUrlResponseDto } from './dto/video-url.response.dto';
import { VideoUploadResponseDto } from './dto/video-upload.response.dto';
import { UPLOAD_SIGNATURE_THROTTLE } from './videos.constants';
import { VideosService } from './videos.service';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a video draft and start the multipart upload',
    description:
      'Pre-registers the video as a draft owned by the authenticated user and opens a multipart upload in the object storage. Returns the public id and the part plan.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload started',
    type: VideoUploadResponseDto,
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
    description: 'File exceeds the maximum size (VIDEO_TOO_LARGE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 415,
    description: 'Unsupported content type (UNSUPPORTED_VIDEO_FORMAT)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Post(':publicId/upload/signatures')
  @Throttle(UPLOAD_SIGNATURE_THROTTLE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Sign a multipart upload operation',
    description:
      'Returns a presigned URL for one multipart operation (upload_part, list_parts, complete or abort) so the client talks directly to the object storage.',
  })
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiResponse({
    status: 201,
    description: 'Presigned URL created',
    type: UploadSignatureResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or part_number out of range',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for this user (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Upload is not pending (INVALID_UPLOAD_STATE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  signUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: SignUploadDto,
  ): Promise<UploadSignatureResponseDto> {
    return this.videosService.signUploadOperation(publicId, user.sub, dto);
  }

  @Post(':publicId/upload/completion')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Confirm the upload and enqueue processing',
    description:
      'Verifies the source object in the storage, moves the video to uploaded and enqueues the video.process job in the same transaction.',
  })
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiResponse({
    status: 202,
    description: 'Upload confirmed; processing enqueued',
    type: UploadCompletionResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for this user (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'Upload not pending (INVALID_UPLOAD_STATE) or object missing / size mismatch (UPLOAD_NOT_COMPLETE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadCompletionResponseDto> {
    return this.videosService.completeUpload(publicId, user.sub);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get the video state and extracted metadata',
    description:
      'Owner only in this phase. Includes a presigned thumbnail URL once the worker has produced the thumbnail.',
  })
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiResponse({
    status: 200,
    description: 'Video state and metadata',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for this user (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    return this.videosService.getOwnedVideo(publicId, user.sub);
  }

  @Get(':publicId/playback')
  @ApiOperation({
    summary: 'Get a short-lived streaming URL',
    description:
      'Owner only in this phase. Returns a presigned GET URL for the source file; the player issues HTTP Range requests directly against the object storage. Requires processing_status = ready.',
  })
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiResponse({
    status: 200,
    description: 'Presigned playback URL',
    type: VideoUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for this user (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getPlaybackUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoUrlResponseDto> {
    return this.videosService.getPlaybackUrl(publicId, user.sub);
  }

  @Get(':publicId/download')
  @ApiOperation({
    summary: 'Get a short-lived URL that forces the original file download',
    description:
      'Owner only in this phase. Returns a presigned GET URL whose response-content-disposition is an attachment with the original file name. Requires processing_status = ready.',
  })
  @ApiParam({ name: 'publicId', example: 'dQw4w9WgXcQ' })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    type: VideoUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for this user (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoUrlResponseDto> {
    return this.videosService.getDownloadUrl(publicId, user.sub);
  }
}
