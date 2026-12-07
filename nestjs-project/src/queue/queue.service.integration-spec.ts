import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import { createTestDataSource } from '../test/create-test-data-source';
import { VIDEO_PROCESS_QUEUE } from './queue.constants';
import { QueueModule } from './queue.module';
import { QueueService } from './queue.service';
import { TEST_QUEUE_SCHEMA } from '../test/queue-schema';

describe('QueueService (integration)', () => {
  let moduleRef: Awaited<ReturnType<typeof compile>>;
  let queue: QueueService;
  let dataSource: DataSource;

  async function compile() {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [databaseConfig, queueConfig],
        }),
        QueueModule,
      ],
    }).compile();
    await module.init();
    return module;
  }

  const jobsFor = (
    videoId: string,
  ): Promise<{ data: unknown; state: string }[]> =>
    dataSource.query(
      `SELECT id, data, state FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = $1 AND data->>'videoId' = $2`,
      [VIDEO_PROCESS_QUEUE, videoId],
    );

  beforeAll(async () => {
    moduleRef = await compile();
    queue = moduleRef.get(QueueService);
    dataSource = createTestDataSource([], { synchronize: false });
    await dataSource.initialize();
  });

  afterAll(async () => {
    await dataSource.destroy();
    await moduleRef.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `DELETE FROM ${TEST_QUEUE_SCHEMA}.job WHERE name = $1`,
      [VIDEO_PROCESS_QUEUE],
    );
  });

  it('stores one job in state created with payload { videoId }', async () => {
    const videoId = '11111111-1111-4111-8111-111111111111';

    const jobId = await queue.enqueueVideoProcessing(videoId);

    expect(jobId).toEqual(expect.any(String));
    const jobs = await jobsFor(videoId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({ videoId });
    expect(jobs[0].state).toBe('created');
  });

  it('does not create a second job while the first is pending', async () => {
    const videoId = '22222222-2222-4222-8222-222222222222';

    await queue.enqueueVideoProcessing(videoId);
    const second = await queue.enqueueVideoProcessing(videoId);

    expect(second).toBeNull();
    expect(await jobsFor(videoId)).toHaveLength(1);
  });

  it('persists the job when the caller transaction commits', async () => {
    const videoId = '33333333-3333-4333-8333-333333333333';

    await dataSource.transaction(async (manager) => {
      await queue.enqueueVideoProcessing(videoId, { manager });
    });

    expect(await jobsFor(videoId)).toHaveLength(1);
  });

  it('discards the job when the caller transaction rolls back', async () => {
    const videoId = '44444444-4444-4444-8444-444444444444';

    await expect(
      dataSource.transaction(async (manager) => {
        await queue.enqueueVideoProcessing(videoId, { manager });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    expect(await jobsFor(videoId)).toHaveLength(0);
  });
});
