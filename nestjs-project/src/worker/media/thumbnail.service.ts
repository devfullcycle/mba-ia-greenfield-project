import { Injectable } from '@nestjs/common';
import { MediaProcessingError } from './media.errors';
import { runProcess } from './run-process';

const FFMPEG_TIMEOUT_MS = 120_000;
/** Fraction of the duration where the thumbnail frame is taken. */
const THUMBNAIL_POSITION = 0.1;

@Injectable()
export class ThumbnailService {
  /** Extracts one JPEG frame at about 10% of the duration and returns its bytes. */
  async extract(input: string, durationSeconds: number): Promise<Buffer> {
    const seekSeconds = (durationSeconds * THUMBNAIL_POSITION).toFixed(3);
    const output = await runProcess(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        seekSeconds,
        '-i',
        input,
        '-frames:v',
        '1',
        '-c:v',
        'mjpeg',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      FFMPEG_TIMEOUT_MS,
    );

    if (output.exitCode !== 0 || output.stdout.length === 0) {
      throw new MediaProcessingError(
        'FFMPEG_FAILED',
        `ffmpeg could not extract a frame: ${output.stderr.trim()}`,
      );
    }
    return output.stdout;
  }
}
