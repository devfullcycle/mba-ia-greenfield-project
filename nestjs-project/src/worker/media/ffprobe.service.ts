import { Injectable } from '@nestjs/common';
import { VideoFailureReason } from '../../videos/videos.constants';
import { FFPROBE_TIMEOUT_MS } from '../worker.constants';
import { PermanentMediaError } from './media.errors';
import type { MediaMetadata } from './media.types';
import { ProcessRunner } from './process-runner';

/**
 * ffprobe stderr messages that mean the input itself cannot be parsed. Any
 * other failure (HTTP error, connection reset, timeout) is treated as
 * transient so the job is retried.
 */
const UNREADABLE_INPUT_PATTERNS = [
  /Invalid data found when processing input/i,
  /moov atom not found/i,
  /EBML header parsing failed/i,
  /could not find codec parameters/i,
];

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string };
}

/** Extracts the persisted metadata with `ffprobe` (TD-08). */
@Injectable()
export class FfprobeService {
  constructor(private readonly runner: ProcessRunner) {}

  async probe(url: string, signal?: AbortSignal): Promise<MediaMetadata> {
    const result = await this.runner.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        url,
      ],
      { timeoutMs: FFPROBE_TIMEOUT_MS, signal },
    );

    if (result.killed) {
      throw new Error('ffprobe was killed (timeout or abort)');
    }
    if (result.exitCode !== 0) {
      if (UNREADABLE_INPUT_PATTERNS.some((p) => p.test(result.stderr))) {
        throw new PermanentMediaError(
          VideoFailureReason.CORRUPT_FILE,
          `ffprobe could not read the file: ${result.stderr.trim()}`,
        );
      }
      throw new Error(
        `ffprobe exited with ${result.exitCode}: ${result.stderr.trim()}`,
      );
    }
    return parseProbeOutput(result.stdout.toString('utf8'));
  }
}

/** Converts ffprobe's JSON into the columns stored on the video row. */
export function parseProbeOutput(json: string): MediaMetadata {
  let output: ProbeOutput;
  try {
    output = JSON.parse(json) as ProbeOutput;
  } catch {
    throw new PermanentMediaError(
      VideoFailureReason.CORRUPT_FILE,
      'ffprobe output is not valid JSON',
    );
  }

  const streams = output.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  const formatName = output.format?.format_name;
  if (!video?.codec_name || !video.width || !video.height || !formatName) {
    throw new PermanentMediaError(
      VideoFailureReason.CORRUPT_FILE,
      'no readable video stream found',
    );
  }
  const audio = streams.find((s) => s.codec_type === 'audio');
  // Browser-recorded WebM often has no duration in the header ("N/A").
  const duration = Number.parseFloat(output.format?.duration ?? '');

  return {
    durationSeconds: Number.isFinite(duration)
      ? Math.round(duration * 1000) / 1000
      : null,
    width: video.width,
    height: video.height,
    videoCodec: video.codec_name,
    audioCodec: audio?.codec_name ?? null,
    containerFormat: formatName,
  };
}
