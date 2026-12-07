import { Test, TestingModule } from '@nestjs/testing';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { VIDEO_PROCESS_QUEUE } from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { QueueService } from '../queue/queue.service';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { WorkerModule } from './worker.module';
import { describeWithFfmpeg } from '../test/describe-with-ffmpeg';
import { TEST_QUEUE_SCHEMA } from '../test/queue-schema';

/** Requires ffmpeg/ffprobe: run inside the `video-worker` container. */
describeWithFfmpeg('WorkerQueueService (integration)', () => {
  const originalPublicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: QueueService;
  let dir: string;
  let withAudio: Buffer;
  let noAudio: Buffer;
  let avi: Buffer;
  let counter = 0;

  const ffmpeg = (...args: string[]) =>
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  const video = [
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=3:size=320x240:rate=25',
  ];

  beforeAll(async () => {
    // Presigned URLs must be readable from inside the container network.
    process.env.STORAGE_PUBLIC_ENDPOINT = process.env.STORAGE_ENDPOINT;
    dir = mkdtempSync(join(tmpdir(), 'worker-it-'));
    ffmpeg(
      ...video,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-pix_fmt',
      'yuv420p',
      '-shortest',
      join(dir, 'a.mp4'),
    );
    ffmpeg(...video, '-an', '-pix_fmt', 'yuv420p', join(dir, 'b.mp4'));
    ffmpeg(...video, '-c:v', 'mpeg4', join(dir, 'c.avi'));
    withAudio = readFileSync(join(dir, 'a.mp4'));
    noAudio = readFileSync(join(dir, 'b.mp4'));
    avi = readFileSync(join(dir, 'c.avi'));

    moduleRef = await Test.createTestingModule({
      imports: [WorkerModule, QueueModule],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    storage = moduleRef.get(StorageService, { strict: false });
    queue = moduleRef.get(QueueService);
  }, 120000);

  afterAll(async () => {
    await moduleRef.close();
    rmSync(dir, { recursive: true, force: true });
    if (originalPublicEndpoint === undefined) {
      delete process.env.STORAGE_PUBLIC_ENDPOINT;
    } else {
      process.env.STORAGE_PUBLIC_ENDPOINT = originalPublicEndpoint;
    }
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await dataSource.query(
      `DELETE FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = $1`,
      [VIDEO_PROCESS_QUEUE],
    );
  });

  async function createVideoWithSource(body: Buffer): Promise<string> {
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: `worker_${++counter}_${Date.now()}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await new ChannelsService(dataSource).createChannel(
      user.id,
      user.email,
    );
    const created = await dataSource.getRepository(Video).save(
      dataSource.getRepository(Video).create({
        channel_id: channel.id,
        public_id: `vid${String(counter).padStart(8, '0')}`,
        title: 'aula',
        original_filename: 'aula.mp4',
        content_type: 'video/mp4',
        size_bytes: String(body.length),
        processing_status: 'uploaded',
      } as Partial<Video>),
    );
    await storage.putObject(sourceKey(created.id), body, 'video/mp4');
    return created.id;
  }

  async function waitForStatus(id: string, ...statuses: string[]) {
    const deadline = Date.now() + 45000;
    for (;;) {
      const row = await dataSource.getRepository(Video).findOneByOrFail({ id });
      if (statuses.includes(row.processing_status)) return row;
      if (Date.now() > deadline) {
        throw new Error(`Timed out; status is ${row.processing_status}`);
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  it('consumes a queued job and takes a valid MP4 to ready with a thumbnail', async () => {
    const id = await createVideoWithSource(withAudio);

    await queue.enqueueVideoProcessing(id);
    const row = await waitForStatus(id, 'ready', 'failed');

    expect(row.processing_status).toBe('ready');
    expect(Number(row.duration_seconds)).toBeGreaterThan(2.5);
    expect(row.width).toBe(320);
    expect(row.height).toBe(240);
    expect(row.video_codec).toBe('h264');
    expect(row.audio_codec).toEqual(expect.any(String));
    expect(row.container).toBe('mp4');
    expect(Number(row.bitrate)).toBeGreaterThan(0);
    expect(row.thumbnail_key).toBe(thumbnailKey(id));
    expect((await storage.headObject(thumbnailKey(id)))?.size).toBeGreaterThan(
      0,
    );
  }, 60000);

  it('ends a video without audio as ready with audio_codec null', async () => {
    const id = await createVideoWithSource(noAudio);

    await queue.enqueueVideoProcessing(id);
    const row = await waitForStatus(id, 'ready', 'failed');

    expect(row.processing_status).toBe('ready');
    expect(row.audio_codec).toBeNull();
  }, 60000);

  it('fails a non-MP4/WebM file without retrying the job', async () => {
    const id = await createVideoWithSource(avi);

    await queue.enqueueVideoProcessing(id);
    const row = await waitForStatus(id, 'ready', 'failed');

    expect(row.processing_status).toBe('failed');
    expect(row.failure_reason).toEqual(expect.any(String));
    const jobs = await dataSource.query<
      { state: string; retry_count: number }[]
    >(
      `SELECT state, retry_count FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = $1 AND data->>'videoId' = $2`,
      [VIDEO_PROCESS_QUEUE, id],
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0].retry_count).toBe(0);
    expect(['completed', 'active']).toContain(jobs[0].state);
  }, 60000);
});
