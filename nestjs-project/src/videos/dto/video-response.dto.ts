import { ApiProperty } from '@nestjs/swagger';
import { VideoFailureReason, VideoProcessingStatus } from '../videos.constants';

export class VideoResponseDto {
  @ApiProperty({ example: 'Qx3v_9aB-1c' })
  public_id: string;

  @ApiProperty({ example: 'clip.mp4' })
  original_filename: string;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ example: 52428800 })
  size_bytes: number;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.PROCESSING,
  })
  processing_status: VideoProcessingStatus;

  @ApiProperty({
    enum: VideoFailureReason,
    nullable: true,
    example: null,
    description: 'Set only when processing_status is `failed`',
  })
  failure_reason: VideoFailureReason | null;

  @ApiProperty({ type: Number, nullable: true, example: 12.48 })
  duration_seconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  video_codec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
  })
  container_format: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Presigned GET URL for the thumbnail, valid for 1 hour; null until the thumbnail exists',
  })
  thumbnail_url: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  processed_at: Date | null;
}
