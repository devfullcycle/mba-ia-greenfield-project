import { ApiProperty } from '@nestjs/swagger';
import { ProcessingStatus } from '../videos.constants';

export class UploadCompletionResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ', minLength: 11, maxLength: 11 })
  public_id: string;

  @ApiProperty({ enum: ProcessingStatus, example: 'uploaded' })
  processing_status: ProcessingStatus;
}
