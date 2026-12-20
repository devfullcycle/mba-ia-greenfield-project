import { Injectable } from '@nestjs/common';
import { StorageService } from '../../storage/storage.service';
import { videoStorageKeys } from '../../videos/videos.constants';
import {
  THUMBNAIL_POSITION_RATIO,
  THUMBNAIL_TIMEOUT_MS,
} from '../worker.constants';
import { ProcessRunner } from './process-runner';

/** Extracts one frame as JPEG and stores it next to the original (TD-08). */
@Injectable()
export class ThumbnailService {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly storage: StorageService,
  ) {}

  /** Returns the storage key of the stored thumbnail. */
  async generate(
    videoId: string,
    sourceUrl: string,
    durationSeconds: number | null,
    signal?: AbortSignal,
  ): Promise<string> {
    const position = thumbnailPosition(durationSeconds);
    const result = await this.runner.run(
      'ffmpeg',
      [
        '-v',
        'error',
        // -ss before -i: fast seek to the nearest seek point (TD-08).
        '-ss',
        position,
        '-i',
        sourceUrl,
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      { timeoutMs: THUMBNAIL_TIMEOUT_MS, signal },
    );

    if (result.killed) {
      throw new Error('ffmpeg was killed (timeout or abort)');
    }
    if (result.exitCode !== 0 || result.stdout.length === 0) {
      throw new Error(
        `ffmpeg produced no thumbnail (exit ${result.exitCode}): ${result.stderr.trim()}`,
      );
    }

    const key = videoStorageKeys.thumbnail(videoId);
    await this.storage.putObject(key, result.stdout, 'image/jpeg');
    return key;
  }
}

/** Seek position for ffmpeg `-ss`, in seconds with millisecond precision. */
export function thumbnailPosition(durationSeconds: number | null): string {
  if (durationSeconds === null || durationSeconds <= 0) {
    return '0';
  }
  return (durationSeconds * THUMBNAIL_POSITION_RATIO).toFixed(3);
}
