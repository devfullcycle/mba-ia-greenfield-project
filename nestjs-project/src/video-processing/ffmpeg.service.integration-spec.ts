import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { testStorageConfig } from '../test/storage-test.helpers';
import { generateTestVideo, isJpeg } from '../test/video-fixture.helpers';
import { FfmpegService, InvalidMediaError } from './ffmpeg.service';

describe('FfmpegService (integration — real ffprobe/ffmpeg over MinIO)', () => {
  const ffmpeg = new FfmpegService();
  const storage = new StorageService(testStorageConfig());
  const prefix = `test/ffmpeg-${randomUUID()}`;
  const videoKey = `${prefix}/video.mp4`;
  const textKey = `${prefix}/not-a-video.mp4`;
  let videoUrl: string;
  let textUrl: string;

  beforeAll(async () => {
    await storage.ensureBucket();
    await storage.putObject(videoKey, await generateTestVideo(3), 'video/mp4');
    await storage.putObject(
      textKey,
      Buffer.from('definitely not a video'),
      'video/mp4',
    );
    videoUrl = await storage.presignInternalGet(videoKey, 600);
    textUrl = await storage.presignInternalGet(textKey, 600);
  }, 60_000);

  afterAll(async () => {
    await storage.deleteObject(videoKey);
    await storage.deleteObject(textKey);
  });

  it('probes duration and metadata from a presigned URL', async () => {
    const { durationSeconds, metadata } = await ffmpeg.probe(videoUrl);

    expect(durationSeconds).toBeCloseTo(3, 0);
    expect(metadata).toEqual(
      expect.objectContaining({
        width: 320,
        height: 240,
        video_codec: 'h264',
        audio_codec: 'aac',
        frame_rate: 25,
      }),
    );
    expect(metadata.format_name).toContain('mp4');
    expect(metadata.bit_rate).toBeGreaterThan(0);
  });

  it('extracts a JPEG frame', async () => {
    const frame = await ffmpeg.extractFrame(videoUrl, 0.3);
    expect(isJpeg(frame)).toBe(true);
  });

  it('rejects a file that is not a video with InvalidMediaError', async () => {
    await expect(ffmpeg.probe(textUrl)).rejects.toBeInstanceOf(
      InvalidMediaError,
    );
  });
});
