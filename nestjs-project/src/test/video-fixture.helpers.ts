import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Generates a real MP4 (H.264 + AAC) with FFmpeg's synthetic sources, so
 * tests exercise the actual ffprobe/ffmpeg binaries without binary fixtures.
 */
export async function generateTestVideo(
  durationSeconds = 3,
  size = '320x240',
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'streamtube-video-'));
  const file = join(dir, 'fixture.mp4');
  try {
    await execFileAsync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${durationSeconds}:size=${size}:rate=25`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${durationSeconds}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      '-movflags',
      '+faststart',
      '-y',
      file,
    ]);
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** JPEG files start with the SOI marker FF D8. */
export function isJpeg(buffer: Buffer): boolean {
  return buffer.length > 2 && buffer[0] === 0xff && buffer[1] === 0xd8;
}
