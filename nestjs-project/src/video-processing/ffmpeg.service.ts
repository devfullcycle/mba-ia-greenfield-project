import { spawn } from 'node:child_process';
import { Injectable } from '@nestjs/common';
import type { VideoMetadata } from '../videos/video-metadata.types';

/** The input is not a decodable video — retrying will not help. */
export class InvalidMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMediaError';
  }
}

export interface ProbeResult {
  durationSeconds: number;
  metadata: VideoMetadata;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

const MAX_THUMBNAIL_WIDTH = 1280;
const STDERR_LIMIT = 4000;

/**
 * Thin wrapper over the ffprobe/ffmpeg binaries (TD-05). Inputs are read
 * straight from a presigned storage URL, so the worker never downloads the
 * whole file; arguments are passed as an array (no shell).
 */
@Injectable()
export class FfmpegService {
  async probe(url: string): Promise<ProbeResult> {
    const result = await this.run('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      url,
    ]);
    if (result.code !== 0) {
      throw this.toError('ffprobe', result);
    }

    let output: FfprobeOutput;
    try {
      output = JSON.parse(result.stdout.toString('utf8')) as FfprobeOutput;
    } catch {
      throw new InvalidMediaError('ffprobe returned unreadable output');
    }

    const video = output.streams?.find((s) => s.codec_type === 'video');
    if (!video || !video.width || !video.height) {
      throw new InvalidMediaError('File has no video stream');
    }
    const audio = output.streams?.find((s) => s.codec_type === 'audio');
    const duration = Number(output.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new InvalidMediaError('Could not determine the video duration');
    }
    const bitRate = Number(output.format?.bit_rate);

    return {
      durationSeconds: duration,
      metadata: {
        format_name: output.format?.format_name ?? 'unknown',
        bit_rate: Number.isFinite(bitRate) ? bitRate : null,
        width: video.width,
        height: video.height,
        video_codec: video.codec_name ?? 'unknown',
        audio_codec: audio?.codec_name ?? null,
        frame_rate: parseFrameRate(video.avg_frame_rate ?? video.r_frame_rate),
      },
    };
  }

  /** Grabs one frame at `atSeconds` as a JPEG (max 1280px wide). */
  async extractFrame(url: string, atSeconds: number): Promise<Buffer> {
    const result = await this.run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      atSeconds.toFixed(3),
      '-i',
      url,
      '-frames:v',
      '1',
      '-vf',
      `scale='min(${MAX_THUMBNAIL_WIDTH},iw)':-2`,
      '-f',
      'image2',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
    if (result.code !== 0) {
      throw this.toError('ffmpeg', result);
    }
    if (result.stdout.length === 0) {
      throw new InvalidMediaError('ffmpeg produced no thumbnail frame');
    }
    return result.stdout;
  }

  private toError(binary: string, result: RunResult): Error {
    const detail = result.stderr.trim() || `exit code ${result.code}`;
    // Decoder/demuxer errors mean the file itself is bad; anything else
    // (network, storage, killed process) is worth a retry.
    if (
      /Invalid data found|could not find codec|moov atom not found|EBML header parsing failed|Invalid argument/i.test(
        detail,
      )
    ) {
      return new InvalidMediaError(`${binary}: ${detail}`);
    }
    return new Error(`${binary} failed: ${detail}`);
  }

  private run(binary: string, args: string[]): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < STDERR_LIMIT) stderr += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) =>
        resolve({
          code,
          stdout: Buffer.concat(stdout),
          stderr: stderr.slice(0, STDERR_LIMIT),
        }),
      );
    });
  }
}

export function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rate = den ? num / den : num;
  return Number.isFinite(rate) ? Math.round(rate * 1000) / 1000 : null;
}
