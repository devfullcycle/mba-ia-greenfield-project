import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalUser } from '../auth/decorators/optional-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { CreateVideoResponseDto, UploadStatusDto } from './dto/upload-plan.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };
const slugParam = {
  name: 'slug',
  description: 'Unique public video id (11 chars)',
  example: 'dQw4w9WgXcQ',
};

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadsService: VideoUploadsService,
    private readonly videosService: VideosService,
  ) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Pre-register a video and start its upload',
    description:
      'Creates the video as a draft in the caller channel, opens an S3 multipart upload and returns one presigned PUT URL per part. The file is uploaded directly to the object storage — never through the API.',
  })
  @ApiResponse({ status: 201, type: CreateVideoResponseDto })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Channel not found',
    schema: errorSchema,
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    return this.videoUploadsService.initiate(user.sub, dto);
  }

  @Get(':slug/upload')
  @ApiBearerAuth('access-token')
  @ApiParam(slugParam)
  @ApiOperation({
    summary: 'Get upload progress to resume an interrupted upload',
    description:
      'Lists the parts already received by the storage and returns fresh presigned URLs only for the missing parts.',
  })
  @ApiResponse({ status: 200, type: UploadStatusDto })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Upload is not in progress',
    schema: errorSchema,
  })
  getUploadStatus(
    @CurrentUser() user: JwtPayload,
    @Param('slug') slug: string,
  ): Promise<UploadStatusDto> {
    return this.videoUploadsService.getUploadStatus(user.sub, slug);
  }

  @Post(':slug/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiParam(slugParam)
  @ApiOperation({
    summary: 'Complete the upload and start processing',
    description:
      'Completes the multipart upload, checks the stored size, moves the video to "processing" and enqueues the processing job. Safe to retry.',
  })
  @ApiResponse({ status: 202, type: VideoResponseDto })
  @ApiResponse({
    status: 400,
    description: 'Validation failed, invalid parts or size mismatch',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Upload is not in progress',
    schema: errorSchema,
  })
  complete(
    @CurrentUser() user: JwtPayload,
    @Param('slug') slug: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<VideoResponseDto> {
    return this.videoUploadsService.complete(user.sub, slug, dto);
  }

  @Public()
  @Get(':slug')
  @ApiParam(slugParam)
  @ApiOperation({
    summary: 'Get a video by its unique URL id',
    description:
      'Ready videos are public. Draft, processing and failed videos are visible only to their owner (send the bearer token).',
  })
  @ApiResponse({ status: 200, type: VideoResponseDto })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  findOne(
    @Param('slug') slug: string,
    @OptionalUser() user?: JwtPayload,
  ): Promise<VideoResponseDto> {
    return this.videosService.findForViewer(slug, user?.sub);
  }

  @Public()
  @Get(':slug/stream')
  @ApiParam(slugParam)
  @ApiOperation({
    summary: 'Stream the video',
    description:
      'Redirects (302) to a short-lived presigned URL on the object storage, which honours Range requests with 206 Partial Content.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to the storage URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video not ready (owner only)',
    schema: errorSchema,
  })
  async stream(
    @Param('slug') slug: string,
    @Res() res: Response,
    @OptionalUser() user?: JwtPayload,
  ): Promise<void> {
    res.redirect(
      HttpStatus.FOUND,
      await this.videosService.getMediaUrl(slug, 'stream', user?.sub),
    );
  }

  @Public()
  @Get(':slug/download')
  @ApiParam(slugParam)
  @ApiOperation({
    summary: 'Download the video',
    description:
      'Redirects (302) to a presigned URL that serves the original file as an attachment.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to the storage URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video not ready (owner only)',
    schema: errorSchema,
  })
  async download(
    @Param('slug') slug: string,
    @Res() res: Response,
    @OptionalUser() user?: JwtPayload,
  ): Promise<void> {
    res.redirect(
      HttpStatus.FOUND,
      await this.videosService.getMediaUrl(slug, 'download', user?.sub),
    );
  }

  @Public()
  @Get(':slug/thumbnail')
  @ApiParam(slugParam)
  @ApiOperation({
    summary: 'Get the video thumbnail',
    description:
      'Redirects (302) to a presigned URL of the JPEG thumbnail generated by the video worker.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to the storage URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video not ready (owner only)',
    schema: errorSchema,
  })
  async thumbnail(
    @Param('slug') slug: string,
    @Res() res: Response,
    @OptionalUser() user?: JwtPayload,
  ): Promise<void> {
    res.redirect(
      HttpStatus.FOUND,
      await this.videosService.getMediaUrl(slug, 'thumbnail', user?.sub),
    );
  }
}
