import type { Queue } from 'bullmq';
import { CleanupScheduler } from './cleanup.scheduler';

describe('CleanupScheduler', () => {
  it('registers one repeatable video.cleanup job with the configured interval', async () => {
    const queue = { upsertJobScheduler: jest.fn().mockResolvedValue({}) };
    const scheduler = new CleanupScheduler(queue as unknown as Queue, {
      redisHost: 'redis',
      redisPort: 6379,
      cleanupIntervalMs: 120000,
      cleanupMinAgeMs: 86400000,
    });

    await scheduler.onApplicationBootstrap();

    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      'video-cleanup',
      { every: 120000 },
      { name: 'video.cleanup', data: {} },
    );
  });
});
