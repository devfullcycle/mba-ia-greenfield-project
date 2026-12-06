import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { MediaToolError, UnsupportedMediaError } from './media-tools.errors';
import type { FfprobeOutput, MediaMetadata } from './media-tools.types';

interface RunResult {
  stdout: Buffer;
  stderr: string;
}

@Injectable()
export class MediaToolsService {
  /**
   * Reads container/stream metadata with `ffprobe`. `source` is a (presigned)
   * URL or a local path. Rejects with `UnsupportedMediaError` when the real
   * container is not MP4 or WebM.
   */
  async probe(source: string): Promise<MediaMetadata> {
    const { stdout } = await this.run('ffprobe', [
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-of',
      'json',
      source,
    ]);
    return parseProbeOutput(
      JSON.parse(stdout.toString('utf8')) as FfprobeOutput,
    );
  }

  /** Extracts one JPEG frame at `atSeconds`, returned in memory. */
  async extractFrame(source: string, atSeconds: number): Promise<Buffer> {
    const { stdout } = await this.run('ffmpeg', [
      '-v',
      'error',
      '-ss',
      String(atSeconds),
      '-i',
      source,
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ]);
    return stdout;
  }

  /**
   * Per-job fallback when the tools cannot read the URL directly: downloads
   * the source to a temp file, runs `fn` with its path and always removes it.
   */
  async withLocalCopy<T>(
    url: string,
    fn: (localPath: string) => Promise<T>,
  ): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'video-'));
    try {
      const response = await fetch(url);
      if (!response.ok || !response.body) {
        throw new Error(`Download failed with status ${response.status}`);
      }
      const localPath = join(dir, 'source');
      await pipeline(
        Readable.fromWeb(response.body as unknown as NodeReadableStream),
        createWriteStream(localPath),
      );
      return await fn(localPath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private run(tool: string, args: string[]): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      // No shell: arguments are passed as an array, never interpolated.
      const child = spawn(tool, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.on('error', (error) =>
        reject(new MediaToolError(tool, null, error.message)),
      );
      child.on('close', (code) => {
        const stderr = Buffer.concat(err).toString('utf8');
        if (code !== 0) {
          reject(new MediaToolError(tool, code, stderr));
          return;
        }
        resolve({ stdout: Buffer.concat(out), stderr });
      });
    });
  }
}

function parseProbeOutput(output: FfprobeOutput): MediaMetadata {
  const container = detectContainer(output);
  const streams = output.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const bitrate = Number(output.format?.bit_rate);

  return {
    durationSeconds: Number(output.format?.duration ?? 0),
    width: video?.width ?? null,
    height: video?.height ?? null,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    bitrate: Number.isFinite(bitrate) && bitrate > 0 ? bitrate : null,
    container,
  };
}

function detectContainer(output: FfprobeOutput): 'mp4' | 'webm' {
  const formatName = output.format?.format_name ?? '';
  const names = formatName.split(',');
  // QuickTime .mov shares the "mov,mp4,..." demuxer name; its brand is "qt  ".
  const isQuickTime = output.format?.tags?.major_brand === 'qt  ';
  if (names.includes('webm')) return 'webm';
  if (names.includes('mp4') && !isQuickTime) return 'mp4';
  throw new UnsupportedMediaError(formatName);
}
