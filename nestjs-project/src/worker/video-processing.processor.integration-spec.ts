import { getQueueToken } from '@nestjs/bullmq';
import { NestFactory } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { execFile } from 'child_process';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { Channel } from '../channels/entities/channel.entity';
import { ChannelsService } from '../channels/channels.service';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import {
  buildOriginalKey,
  buildThumbnailKey,
} from '../videos/videos.storage-keys';
import {
  VIDEO_CLEANUP_JOB_NAME,
  VIDEO_PROCESS_JOB_NAME,
} from '../videos/videos.constants';
import { DataSource, Repository } from 'typeorm';
import { WorkerModule } from './worker.module';

const execFileAsync = promisify(execFile);

async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 30000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

// Runs in the video-worker container: the processor shells out to ffmpeg and ffprobe.
describe('VideoProcessingProcessor (integration)', () => {
  let context: Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let userRepository: Repository<User>;
  let channelsService: ChannelsService;
  let storage: StorageService;
  let queue: Queue;
  let sampleVideo: Buffer;
  let counter = 0;

  beforeAll(async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'processor-spec-'));
    const samplePath = join(workDir, 'sample.mp4');
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=320x240:rate=25',
      samplePath,
    ]);
    sampleVideo = await readFile(samplePath);
    await rm(workDir, { recursive: true, force: true });

    // The real worker entrypoint wiring: starts the BullMQ consumer as well.
    context = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });
    dataSource = context.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    userRepository = dataSource.getRepository(User);
    channelsService = new ChannelsService(dataSource);
    storage = context.get(StorageService);
    queue = context.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  }, 60000);

  afterAll(async () => {
    await context.close();
  });

  beforeEach(async () => {
    await queue.drain();
    await cleanAllTables(dataSource);
  });

  /** Creates an owned video whose original object is `content` and is in the uploaded state. */
  async function createUploadedVideo(
    content: Buffer,
    contentType: string,
  ): Promise<Video> {
    counter += 1;
    const user = await userRepository.save(
      userRepository.create({
        email: `processor_${counter}@example.com`,
        password: 'hashed',
      }),
    );
    const channel: Channel = await channelsService.createChannel(
      user.id,
      user.email,
    );
    const publicId = `proc${String(counter).padStart(7, '0')}`;
    const storageKey = buildOriginalKey(publicId);
    await storage.putObject(storageKey, content, contentType);
    return videoRepository.save(
      videoRepository.create({
        public_id: publicId,
        owner_id: channel.id,
        status: VideoStatus.UPLOADED,
        storage_key: storageKey,
        declared_size_bytes: content.length,
      }),
    );
  }

  async function readVideo(id: string): Promise<Video> {
    return videoRepository.findOneByOrFail({ id });
  }

  async function fetchObject(key: string): Promise<Buffer> {
    const url = await storage.getInternalObjectUrl(key);
    const response = await fetch(url);
    return Buffer.from(await response.arrayBuffer());
  }

  it('moves an uploaded video to ready with duration, metadata and thumbnail', async () => {
    const video = await createUploadedVideo(sampleVideo, 'video/mp4');

    await queue.add(VIDEO_PROCESS_JOB_NAME, { videoId: video.id });

    const ready = await waitFor(
      () => readVideo(video.id),
      (v) => v.status === VideoStatus.READY,
    );
    expect(ready.duration_seconds).toBeGreaterThan(2.5);
    expect(ready.duration_seconds).toBeLessThan(3.5);
    const streams = (ready.metadata?.streams ?? []) as {
      codec_type: string;
    }[];
    expect(streams.map((s) => s.codec_type)).toContain('video');
    expect(ready.thumbnail_key).toBe(buildThumbnailKey(video.public_id));
    expect(await storage.headObject(ready.thumbnail_key!)).not.toBeNull();

    const thumbnail = await fetchObject(ready.thumbnail_key!);
    expect(thumbnail[0]).toBe(0xff);
    expect(thumbnail[1]).toBe(0xd8);
  }, 60000);

  it('keeps the result when the same job runs again', async () => {
    const video = await createUploadedVideo(sampleVideo, 'video/mp4');
    const first = await queue.add(VIDEO_PROCESS_JOB_NAME, {
      videoId: video.id,
    });
    await waitFor(
      () => readVideo(video.id),
      (v) => v.status === VideoStatus.READY,
    );
    const before = await readVideo(video.id);
    const thumbnailBefore = await fetchObject(before.thumbnail_key!);

    const second = await queue.add(VIDEO_PROCESS_JOB_NAME, {
      videoId: video.id,
    });
    await waitFor(
      async () => (await queue.getJob(second.id!))?.getState(),
      (state) => state === 'completed',
    );

    const after = await readVideo(video.id);
    expect(first.id).not.toBe(second.id);
    expect(after.status).toBe(VideoStatus.READY);
    expect(after.thumbnail_key).toBe(before.thumbnail_key);
    expect(after.duration_seconds).toBe(before.duration_seconds);
    expect(after.metadata).toEqual(before.metadata);
    expect(
      (await fetchObject(after.thumbnail_key!)).equals(thumbnailBefore),
    ).toBe(true);
  }, 60000);

  it('registers the repeatable video.cleanup scheduler when the worker starts', async () => {
    const schedulers = await queue.getJobSchedulers();

    const cleanup = schedulers.find((entry) => entry.key === 'video-cleanup');
    expect(cleanup?.name).toBe('video.cleanup');
  });

  it('consumes a video.cleanup job and removes a failed video older than the minimum age', async () => {
    const video = await createUploadedVideo(Buffer.from('broken'), 'video/mp4');
    await videoRepository.update(
      { id: video.id },
      { status: VideoStatus.FAILED, failure_reason: 'NOT_A_VIDEO' },
    );
    await dataSource.query(
      `UPDATE "videos" SET "updated_at" = now() - interval '3 days' WHERE "id" = $1`,
      [video.id],
    );

    await queue.add(VIDEO_CLEANUP_JOB_NAME, {});

    await waitFor(
      () => videoRepository.findOneBy({ id: video.id }),
      (row) => row === null,
    );
    expect(await storage.headObject(video.storage_key)).toBeNull();
  }, 60000);

  it('marks a file that is not a video as failed with NOT_A_VIDEO after the last attempt', async () => {
    const video = await createUploadedVideo(
      Buffer.from('this is not a video'),
      'text/plain',
    );

    const job = await queue.add(VIDEO_PROCESS_JOB_NAME, { videoId: video.id });

    const failed = await waitFor(
      () => readVideo(video.id),
      (v) => v.status === VideoStatus.FAILED,
    );
    expect(failed.failure_reason).toBe('NOT_A_VIDEO');
    expect(failed.thumbnail_key).toBeNull();
    const finished = await waitFor(
      () => queue.getJob(job.id!),
      (j) => j?.finishedOn !== undefined,
    );
    expect(finished?.attemptsMade).toBe(3);
  }, 60000);
});
