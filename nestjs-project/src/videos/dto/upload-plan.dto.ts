import { ApiProperty } from '@nestjs/swagger';
import { VideoResponseDto } from './video-response.dto';

export class PresignedPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ description: 'Presigned PUT URL on the object storage' })
  url: string;
}

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: '"9b2cf535f27731c974343645a3985328"' })
  etag: string;

  @ApiProperty({ example: 104857600 })
  size: number;
}

export class UploadPlanDto {
  @ApiProperty({ example: 104857600 })
  part_size: number;

  @ApiProperty({ example: 103 })
  part_count: number;

  @ApiProperty({ example: '2026-12-15T04:00:00.000Z' })
  expires_at: string;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}

export class UploadStatusDto extends UploadPlanDto {
  @ApiProperty({ type: [UploadedPartDto] })
  uploaded_parts: UploadedPartDto[];
}

export class CreateVideoResponseDto extends VideoResponseDto {
  @ApiProperty({ type: UploadPlanDto })
  upload: UploadPlanDto;
}
