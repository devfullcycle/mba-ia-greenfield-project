import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class InitUploadDto {
  // The 10GB ceiling is enforced by VideosService, so it returns UPLOAD_SIZE_EXCEEDED.
  @IsInt()
  @Min(1)
  sizeBytes: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  contentType: string;

  /** Original name of the file, such as `holiday.mp4`. Used to name the downloaded file. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;
}
