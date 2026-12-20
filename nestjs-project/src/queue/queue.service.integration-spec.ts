import { randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { PgBoss } from 'pg-boss';
import { DataSource } from 'typeorm';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import { createTestDataSource } from '../test/create-test-data-source';
import {
  PG_BOSS,
  PG_BOSS_APPLICATION_NAME,
  QUEUE_NAMES,
} from './queue.constants';
import { QueueModule } from './queue.module';
import { QueueService } from './queue.service';
import { queryRunnerDb } from './query-runner-db.adapter';

const BOOT_TIMEOUT_MS = 60000;

const createQueueModule = async (): Promise<TestingModule> =>
  Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig] }),
      QueueModule,
    ],
  }).compile();

describe('QueueService (integration)', () => {
  let module: TestingModule;
  let queueService: QueueService;
  let boss: PgBoss;
  let dataSource: DataSource;
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    module = await createQueueModule();
    queueService = module.get(QueueService);
    boss = module.get(PG_BOSS);
    dataSource = createTestDataSource([], { synchronize: false });
    await dataSource.initialize();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    if (createdJobIds.length > 0) {
      await boss.deleteJob(QUEUE_NAMES.VIDEO_PROCESSING, createdJobIds);
    }
    await module.close();
    await dataSource.destroy();
  });

  const findVideoProcessingJobs = async (id: string) =>
    boss.findJobs(QUEUE_NAMES.VIDEO_PROCESSING, { id });

  it('should create the configured pg-boss schema and the video queues on startup', async () => {
    const schemas = await dataSource.query<{ schema_name: string }[]>(
      `SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1`,
      [queueConfig().schema],
    );

    expect(schemas).toHaveLength(1);
    await expect(
      boss.getQueue(QUEUE_NAMES.VIDEO_PROCESSING_DLQ),
    ).resolves.not.toBeNull();
    await expect(
      boss.getQueue(QUEUE_NAMES.VIDEO_UPLOAD_RECONCILE),
    ).resolves.not.toBeNull();
  });

  it('should configure video-processing with retries, expiration, heartbeat and the dead letter queue', async () => {
    const queue = await boss.getQueue(QUEUE_NAMES.VIDEO_PROCESSING);

    expect(queue).toMatchObject({
      deadLetter: QUEUE_NAMES.VIDEO_PROCESSING_DLQ,
      retryLimit: 2,
      retryBackoff: true,
      expireInSeconds: 7200,
      heartbeatSeconds: 120,
    });
  });

  it('should create exactly one job when the transaction commits', async () => {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.startTransaction();
    const videoId = randomUUID();

    const jobId = await queueService.sendInTransaction(
      QUEUE_NAMES.VIDEO_PROCESSING,
      { video_id: videoId },
      queryRunner,
    );
    await queryRunner.commitTransaction();
    await queryRunner.release();
    createdJobIds.push(jobId);

    const jobs = await findVideoProcessingJobs(jobId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({ video_id: videoId });
  });

  it('should leave no job when the transaction rolls back', async () => {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.startTransaction();

    const jobId = await queueService.sendInTransaction(
      QUEUE_NAMES.VIDEO_PROCESSING,
      { video_id: randomUUID() },
      queryRunner,
    );
    await queryRunner.rollbackTransaction();
    await queryRunner.release();

    await expect(findVideoProcessingJobs(jobId)).resolves.toHaveLength(0);
  });

  it('should reject a QueryRunner without an active transaction', async () => {
    const queryRunner = dataSource.createQueryRunner();

    await expect(
      queueService.sendInTransaction(
        QUEUE_NAMES.VIDEO_PROCESSING,
        { video_id: randomUUID() },
        queryRunner,
      ),
    ).rejects.toThrow('active transaction');
    await queryRunner.release();
  });

  it('should return RETURNING rows from the adapter for INSERT and UPDATE statements', async () => {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.startTransaction();
    await queryRunner.query(
      'CREATE TEMP TABLE adapter_probe (id serial PRIMARY KEY, label text) ON COMMIT DROP',
    );
    const db = queryRunnerDb(queryRunner);

    const inserted = await db.executeSql(
      'INSERT INTO adapter_probe (label) VALUES ($1) RETURNING id',
      ['a'],
    );
    const updated = await db.executeSql(
      'UPDATE adapter_probe SET label = $1 RETURNING id, label',
      ['b'],
    );
    await queryRunner.rollbackTransaction();
    await queryRunner.release();

    expect(inserted.rows).toEqual([{ id: 1 }]);
    expect(updated.rows).toEqual([{ id: 1, label: 'b' }]);
  });
});

describe('QueueModule shutdown (integration)', () => {
  it(
    'should close every pg-boss connection when the module is destroyed',
    async () => {
      const dataSource = createTestDataSource([], { synchronize: false });
      await dataSource.initialize();
      // Only connections from this container: the running video-worker
      // holds pg-boss connections with the same application_name.
      const countConnections = async (): Promise<number> => {
        const [row] = await dataSource.query<{ count: string }[]>(
          `SELECT count(*) FROM pg_stat_activity
           WHERE application_name = $1 AND client_addr = inet_client_addr()`,
          [PG_BOSS_APPLICATION_NAME],
        );
        return Number(row.count);
      };

      const module = await createQueueModule();
      const openWhileRunning = await countConnections();
      await module.close();
      const openAfterStop = await countConnections();
      await dataSource.destroy();

      expect(openWhileRunning).toBeGreaterThan(0);
      expect(openAfterStop).toBe(0);
    },
    BOOT_TIMEOUT_MS,
  );
});
