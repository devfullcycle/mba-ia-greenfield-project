import { ApiProperty } from '@nestjs/swagger';
import { ProcessingStatus, PublicationStatus } from '../videos.constants';

export class VideoUploadResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ', minLength: 11, maxLength: 11 })
  public_id: string;

  @ApiProperty({ enum: ProcessingStatus, example: 'pending_upload' })
  processing_status: ProcessingStatus;

  @ApiProperty({ enum: PublicationStatus, example: 'draft' })
  publication_status: PublicationStatus;

  @ApiProperty({ example: 67108864 })
  part_size_bytes: number;

  @ApiProperty({ example: 16 })
  total_parts: number;
}
