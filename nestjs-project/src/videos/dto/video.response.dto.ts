import { ApiProperty } from '@nestjs/swagger';
import { ProcessingStatus, PublicationStatus } from '../videos.constants';

export class VideoResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ', minLength: 11, maxLength: 11 })
  public_id: string;

  @ApiProperty({ example: 'aula' })
  title: string;

  @ApiProperty({ enum: ProcessingStatus, example: 'ready' })
  processing_status: ProcessingStatus;

  @ApiProperty({ enum: PublicationStatus, example: 'draft' })
  publication_status: PublicationStatus;

  @ApiProperty({ example: 1073741824 })
  size_bytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 3.021 })
  duration_seconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1280 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 720 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  video_codec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 812345 })
  bitrate: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'mp4' })
  container: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Presigned GET URL; only present when the thumbnail exists',
  })
  thumbnail_url: string | null;

  @ApiProperty({ type: String, nullable: true })
  failure_reason: string | null;

  @ApiProperty({ example: '2026-12-06T19:41:25.000Z' })
  created_at: string;
}
