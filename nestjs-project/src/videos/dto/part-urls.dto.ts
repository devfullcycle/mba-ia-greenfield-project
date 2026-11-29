import { ArrayNotEmpty, IsArray, IsInt, Min } from 'class-validator';

export class PartUrlsDto {
  // The upper bound depends on the video's declared size, so VideosService checks it.
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  @Min(1, { each: true })
  partNumbers: number[];
}
