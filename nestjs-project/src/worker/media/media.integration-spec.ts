import { execFile } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { FfprobeService } from './ffprobe.service';
import { MediaProcessingError } from './media.errors';
import { ThumbnailService } from './thumbnail.service';

const execFileAsync = promisify(execFile);

// Runs in the video-worker container, which has ffmpeg and ffprobe installed.
describe('FfprobeService and ThumbnailService (integration)', () => {
  let workDir: string;
  let videoPath: string;
  let audioOnlyPath: string;
  let textPath: string;
  let ffprobe: FfprobeService;
  let thumbnail: ThumbnailService;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'media-spec-'));
    videoPath = join(workDir, 'sample.mp4');
    audioOnlyPath = join(workDir, 'sound.mp3');
    textPath = join(workDir, 'notes.txt');

    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=320x240:rate=25',
      videoPath,
    ]);
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=2',
      audioOnlyPath,
    ]);
    await writeFile(textPath, 'this is not a video');

    ffprobe = new FfprobeService();
    thumbnail = new ThumbnailService();
  });

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('reads the duration and the streams of a video file', async () => {
    const result = await ffprobe.probe(videoPath);

    expect(result.durationSeconds).toBeGreaterThan(2.5);
    expect(result.durationSeconds).toBeLessThan(3.5);
    const streams = result.metadata.streams as { codec_type: string }[];
    expect(streams.map((stream) => stream.codec_type)).toContain('video');
  });

  it('rejects a file that is not media with NOT_A_VIDEO', async () => {
    await expect(ffprobe.probe(textPath)).rejects.toMatchObject({
      code: 'NOT_A_VIDEO',
    });
  });

  it('rejects an audio-only file with NOT_A_VIDEO', async () => {
    const error = await ffprobe.probe(audioOnlyPath).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MediaProcessingError);
    expect((error as MediaProcessingError).code).toBe('NOT_A_VIDEO');
  });

  it('extracts a JPEG frame from the video', async () => {
    const frame = await thumbnail.extract(videoPath, 3);

    // JPEG files start with the SOI marker FF D8 and end with EOI FF D9.
    expect(frame[0]).toBe(0xff);
    expect(frame[1]).toBe(0xd8);
    expect(frame[frame.length - 2]).toBe(0xff);
    expect(frame[frame.length - 1]).toBe(0xd9);
  });

  it('gives the same frame bytes for the same input', async () => {
    const first = await thumbnail.extract(videoPath, 3);
    const second = await thumbnail.extract(videoPath, 3);

    expect(second.equals(first)).toBe(true);
  });
});
