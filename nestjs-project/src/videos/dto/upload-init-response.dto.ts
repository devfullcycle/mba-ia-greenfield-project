import { ApiProperty } from '@nestjs/swagger';
import { VideoProcessingStatus } from '../videos.constants';

export class UploadInitResponseDto {
  @ApiProperty({
    description: 'Public identifier used in the video URLs',
    example: 'Qx3v_9aB-1c',
    minLength: 11,
    maxLength: 11,
  })
  public_id: string;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.UPLOADING,
    description: 'Always `uploading` right after init',
  })
  processing_status: VideoProcessingStatus;

  @ApiProperty({
    description: 'Size of every part except the last, in bytes',
    example: 16777216,
  })
  part_size_bytes: number;

  @ApiProperty({
    description: 'Number of parts; part numbers are 1..part_count',
    example: 4,
  })
  part_count: number;
}
