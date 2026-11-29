export type MediaErrorCode =
  'NOT_A_VIDEO' | 'FFPROBE_FAILED' | 'FFMPEG_FAILED' | 'MEDIA_TIMEOUT';

/** A media tool failed on the input. The code becomes the video's failure_reason. */
export class MediaProcessingError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MediaProcessingError';
  }
}
