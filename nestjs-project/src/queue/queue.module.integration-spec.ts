import { getQueueToken, Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Job, Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import {
  VIDEO_PROCESSING_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
} from './queue.constants';
import { QueueModule } from './queue.module';

interface ProcessingJobData {
  fail: boolean;
}

const POLL_INTERVAL_MS = 100;
const WAIT_TIMEOUT_MS = 20000;

@Processor(VIDEO_PROCESSING_QUEUE)
class VideoProcessingTestConsumer extends WorkerHost {
  readonly processedJobIds: string[] = [];

  process(job: Job<ProcessingJobData>): Promise<string> {
    this.processedJobIds.push(job.id ?? '');
    if (job.data.fail) {
      return Promise.reject(new Error('simulated processing failure'));
    }
    return Promise.resolve('processed');
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function waitForJobState(
  queue: Queue,
  jobId: string,
  expectedState: 'completed' | 'failed',
): Promise<Job> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const job = await queue.getJob(jobId);
    if (job && (await job.getState()) === expectedState) {
      // Re-read after the state matches, so fields such as returnvalue are current.
      const settled = await queue.getJob(jobId);
      if (settled) {
        return settled;
      }
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Job ${jobId} did not reach state "${expectedState}" within ${WAIT_TIMEOUT_MS}ms`,
  );
}

describe('video-processing queue (integration)', () => {
  let module: TestingModule;
  let queue: Queue<ProcessingJobData>;
  let consumer: VideoProcessingTestConsumer;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
      ],
      providers: [VideoProcessingTestConsumer],
    }).compile();

    await module.init();

    queue = module.get<Queue<ProcessingJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );
    consumer = module.get(VideoProcessingTestConsumer);
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    consumer.processedJobIds.length = 0;
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  it('consumes a job added to the video-processing queue', async () => {
    const added = await queue.add('process-video', { fail: false });

    const job = await waitForJobState(queue, added.id ?? '', 'completed');

    expect(consumer.processedJobIds).toEqual([added.id]);
    expect(job.data).toEqual({ fail: false });
    expect(job.returnvalue).toBe('processed');
  });

  it('retries a failing job up to the configured attempts, then leaves it failed', async () => {
    const added = await queue.add('process-video', { fail: true });

    const job = await waitForJobState(queue, added.id ?? '', 'failed');

    const attempts = VIDEO_PROCESSING_JOB_OPTIONS.attempts;
    expect(attempts).toBe(3);
    expect(job.attemptsMade).toBe(attempts);
    expect(
      consumer.processedJobIds.filter((id) => id === added.id),
    ).toHaveLength(attempts ?? 0);
  });
});
