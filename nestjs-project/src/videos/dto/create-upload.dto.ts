import { IsInt, IsNotEmpty, IsString, Length, Min } from 'class-validator';

/**
 * Shape checks only. The format allowlist and the 10 GiB limit are business
 * rules checked by VideosService, so they answer 415 / 413 instead of 400.
 */
export class CreateUploadDto {
  /**
   * Original filename; its extension must match `content_type`.
   * @example 'clip.mp4'
   */
  @IsString()
  @Length(1, 255)
  filename: string;

  /**
   * MIME type of the file: `video/mp4` or `video/webm`.
   * @example 'video/mp4'
   */
  @IsString()
  @IsNotEmpty()
  content_type: string;

  /**
   * File size in bytes, up to 10737418240 (10 GiB).
   * @example 52428800
   */
  @IsInt()
  @Min(1)
  size_bytes: number;
}
