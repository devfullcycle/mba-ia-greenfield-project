import { Injectable } from '@nestjs/common';
import { MediaProcessingError } from './media.errors';
import { runProcess } from './run-process';

const FFPROBE_TIMEOUT_MS = 60_000;

export interface ProbeResult {
  durationSeconds: number;
  /** The ffprobe JSON output (`format` and `streams`). */
  metadata: Record<string, unknown>;
}

interface FfprobeJson {
  format?: { duration?: string };
  streams?: { codec_type?: string }[];
}

@Injectable()
export class FfprobeService {
  /** Reads the container and stream metadata. Accepts a local path or an HTTP URL. */
  async probe(input: string): Promise<ProbeResult> {
    const output = await runProcess(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', input],
      FFPROBE_TIMEOUT_MS,
    );

    if (output.exitCode !== 0) {
      // ffprobe exits non-zero on input it cannot parse, which is the normal
      // result for a file that is not media.
      throw new MediaProcessingError(
        'NOT_A_VIDEO',
        `ffprobe could not read the input: ${output.stderr.trim()}`,
      );
    }

    const parsed = JSON.parse(output.stdout.toString('utf8')) as FfprobeJson;
    const hasVideo = (parsed.streams ?? []).some(
      (stream) => stream.codec_type === 'video',
    );
    if (!hasVideo) {
      throw new MediaProcessingError(
        'NOT_A_VIDEO',
        'the input has no video stream',
      );
    }

    const durationSeconds = Number.parseFloat(parsed.format?.duration ?? '');
    return {
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
      metadata: parsed as Record<string, unknown>,
    };
  }
}
