import { ApiProperty } from '@nestjs/swagger';
import { VideoProcessingStatus } from '../videos.constants';

export class CompleteUploadResponseDto {
  @ApiProperty({ example: 'Qx3v_9aB-1c' })
  public_id: string;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.PROCESSING,
    description: 'Always `processing` after a successful finalize',
  })
  processing_status: VideoProcessingStatus;
}
