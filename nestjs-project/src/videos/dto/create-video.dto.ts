import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsPositive,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateVideoDto {
  @ApiProperty({ example: 'aula.mp4', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  @ApiProperty({ example: 'video/mp4', enum: ['video/mp4', 'video/webm'] })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  content_type: string;

  @ApiProperty({ example: 1073741824, description: 'File size in bytes' })
  @IsInt()
  @IsPositive()
  size_bytes: number;
}
