import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  redisHost: process.env.REDIS_HOST!,
  redisPort: parseInt(process.env.REDIS_PORT || '6379', 10),
  // How often the cleanup job runs, and how old an abandoned upload or a
  // failed video must be before the cleanup removes it.
  cleanupIntervalMs: parseInt(process.env.CLEANUP_INTERVAL_MS || '3600000', 10),
  cleanupMinAgeMs: parseInt(process.env.CLEANUP_MIN_AGE_MS || '86400000', 10),
}));
