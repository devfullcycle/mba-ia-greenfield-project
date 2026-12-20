import { execFileSync, spawnSync } from 'child_process';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'pg-boss';
import { DataSource } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import type { VideoProcessingJobData } from '../../queue/queue.types';
import { StorageService } from '../../storage/storage.service';
import { cleanAllTables } from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from '../../videos/entities/video.entity';
import { generatePublicId } from '../../videos/public-id.util';
import {
  VideoFailureReason,
  VideoProcessingStatus,
  videoStorageKeys,
} from '../../videos/videos.constants';
import { WorkerModule } from '../worker.module';
import { VideoProcessingHandler } from './video-processing.handler';

/**
 * Needs the ffmpeg/ffprobe binaries, so it runs in the `video-worker`
 * container: `docker compose exec video-worker npx jest <this file>`.
 * In the API container (no FFmpeg) the suite is skipped.
 */
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const describeWithFfmpeg = hasFfmpeg ? describe : describe.skip;

const CLIP_SECONDS = 3;

/** Encodes a short test pattern with a sine tone using the given codecs. */
const encodeClip = (dir: string, name: string, videoArgs: string[]): Buffer => {
  const output = join(dir, name);
  execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${CLIP_SECONDS}:size=320x240:rate=25`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${CLIP_SECONDS}`,
    ...videoArgs,
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-shortest',
    '-movflags', '+faststart',
    output,
  ]); // prettier-ignore
  return readFileSync(output);
};

describeWithFfmpeg('VideoProcessingHandler (integration)', () => {
  let module: TestingModule;
  let handler: VideoProcessingHandler;
  let storage: StorageService;
  let dataSource: DataSource;
  let fixturesDir: string;
  let h264Clip: Buffer;
  let hevcClip: Buffer;
  const storedKeys: string[] = [];

  beforeAll(async () => {
    fixturesDir = mkdtempSync(join(tmpdir(), 'video-processing-'));
    h264Clip = encodeClip(fixturesDir, 'h264-aac.mp4', ['-c:v', 'libx264']);
    hevcClip = encodeClip(fixturesDir, 'hevc-aac.mp4', [
      '-c:v', 'libx265',
      '-x265-params', 'log-level=error',
      '-tag:v', 'hvc1',
    ]); // prettier-ignore

    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    handler = module.get(VideoProcessingHandler);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
  }, 120000);

  afterAll(async () => {
    for (const key of storedKeys) {
      await storage.deleteObject(key);
    }
    await cleanAllTables(dataSource);
    await module.close();
    rmSync(fixturesDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  /** A video row in `processing` whose original holds `content` (if any). */
  const seedProcessingVideo = async (
    content: Buffer | null,
    overrides: Partial<Video> = {},
  ): Promise<Video> => {
    const user = await dataSource.getRepository(User).save({
      email: `worker_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'Worker',
      nickname: `worker_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
    const id = randomUUID();
    const storageKey = videoStorageKeys.original(id);
    if (content) {
      await storage.putObject(storageKey, content, 'video/mp4');
      storedKeys.push(storageKey);
    }
    storedKeys.push(videoStorageKeys.thumbnail(id));
    return dataSource.getRepository(Video).save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: content?.length ?? 1024,
      storage_key: storageKey,
      upload_id: null,
      processing_status: VideoProcessingStatus.PROCESSING,
      ...overrides,
    });
  };

  const jobFor = (video: Video): Job<VideoProcessingJobData> =>
    ({
      id: randomUUID(),
      name: 'video-processing',
      data: { video_id: video.id },
      signal: new AbortController().signal,
    }) as Job<VideoProcessingJobData>;

  const reload = (video: Video): Promise<Video> =>
    dataSource.getRepository(Video).findOneByOrFail({ id: video.id });

  it('should turn an H.264/AAC MP4 into a ready video with metadata and thumbnail', async () => {
    const video = await seedProcessingVideo(h264Clip);

    await handler.handle(jobFor(video));

    const ready = await reload(video);
    expect(ready).toMatchObject({
      processing_status: VideoProcessingStatus.READY,
      failure_reason: null,
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: 'aac',
      thumbnail_key: videoStorageKeys.thumbnail(video.id),
    });
    expect(ready.container_format).toContain('mp4');
    expect(ready.duration_seconds).toBeCloseTo(CLIP_SECONDS, 0);
    expect(ready.processed_at).toBeInstanceOf(Date);
    const thumbnail = await storage.headObject(ready.thumbnail_key!);
    expect(thumbnail).toMatchObject({ contentType: 'image/jpeg' });
    expect(thumbnail!.contentLength).toBeGreaterThan(0);
  }, 60000);

  it('should mark an HEVC file failed with UNSUPPORTED_FORMAT', async () => {
    const video = await seedProcessingVideo(hevcClip);

    await expect(handler.handle(jobFor(video))).resolves.toBeUndefined();

    expect(await reload(video)).toMatchObject({
      processing_status: VideoProcessingStatus.FAILED,
      failure_reason: VideoFailureReason.UNSUPPORTED_FORMAT,
      thumbnail_key: null,
    });
  }, 60000);

  it('should mark an unreadable file failed with CORRUPT_FILE', async () => {
    const video = await seedProcessingVideo(randomBytes(64 * 1024));

    await expect(handler.handle(jobFor(video))).resolves.toBeUndefined();

    expect(await reload(video)).toMatchObject({
      processing_status: VideoProcessingStatus.FAILED,
      failure_reason: VideoFailureReason.CORRUPT_FILE,
    });
  }, 60000);

  it('should rethrow when the original cannot be read from storage and keep the video processing', async () => {
    // No object stored: ffprobe gets an HTTP 404, which is not a file defect.
    const video = await seedProcessingVideo(null);

    await expect(handler.handle(jobFor(video))).rejects.toThrow();

    expect(await reload(video)).toMatchObject({
      processing_status: VideoProcessingStatus.PROCESSING,
      failure_reason: null,
    });
  }, 60000);

  it('should complete without changes for a video that is already ready', async () => {
    const processedAt = new Date('2026-01-01T00:00:00Z');
    const video = await seedProcessingVideo(h264Clip, {
      processing_status: VideoProcessingStatus.READY,
      processed_at: processedAt,
    });

    await handler.handle(jobFor(video));

    expect(await reload(video)).toMatchObject({
      processing_status: VideoProcessingStatus.READY,
      processed_at: processedAt,
      thumbnail_key: null,
    });
  }, 60000);
});
