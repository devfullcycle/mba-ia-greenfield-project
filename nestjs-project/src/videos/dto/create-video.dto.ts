import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ALLOWED_VIDEO_CONTENT_TYPES,
  type AllowedVideoContentType,
  MAX_VIDEO_SIZE_BYTES,
} from '../videos.constants';

export class CreateVideoDto {
  @ApiProperty({ example: 'Minha primeira viagem', maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  @ApiProperty({ example: 'viagem.mp4', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name: string;

  @ApiProperty({
    example: 734003200,
    minimum: 1,
    maximum: MAX_VIDEO_SIZE_BYTES,
    description: 'File size in bytes (max 10 GiB)',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  file_size: number;

  @ApiProperty({ enum: ALLOWED_VIDEO_CONTENT_TYPES, example: 'video/mp4' })
  @IsIn(ALLOWED_VIDEO_CONTENT_TYPES)
  content_type: AllowedVideoContentType;
}
