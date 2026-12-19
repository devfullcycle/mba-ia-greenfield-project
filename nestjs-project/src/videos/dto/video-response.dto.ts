import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class VideoMetadataDto {
  @ApiProperty({ example: 'mov,mp4,m4a,3gp,3g2,mj2' })
  format_name: string;

  @ApiProperty({ type: Number, nullable: true, example: 1250000 })
  bit_rate: number | null;

  @ApiProperty({ example: 1920 })
  width: number;

  @ApiProperty({ example: 1080 })
  height: number;

  @ApiProperty({ example: 'h264' })
  video_codec: string;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 29.97 })
  frame_rate: number | null;
}

export class VideoChannelDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'jonathan' })
  nickname: string;

  @ApiProperty({ example: 'jonathan' })
  name: string;
}

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ', description: 'Unique public id' })
  slug: string;

  @ApiProperty({ example: 'http://localhost:3000/videos/dQw4w9WgXcQ' })
  url: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty()
  original_filename: string;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ example: 734003200 })
  size_bytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 212.48 })
  duration_seconds: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ type: String, nullable: true })
  processing_error: string | null;

  @ApiProperty({ example: '/videos/dQw4w9WgXcQ/stream' })
  stream_url: string;

  @ApiProperty({ example: '/videos/dQw4w9WgXcQ/download' })
  download_url: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '/videos/dQw4w9WgXcQ/thumbnail',
  })
  thumbnail_url: string | null;

  @ApiProperty({ type: VideoChannelDto })
  channel: VideoChannelDto;

  @ApiProperty()
  created_at: Date;

  @ApiProperty({ type: Date, nullable: true })
  processed_at: Date | null;
}
