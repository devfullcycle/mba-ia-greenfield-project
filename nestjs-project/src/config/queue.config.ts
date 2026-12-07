import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  // Tests use their own schema so a running worker never takes their jobs
  schema: process.env.QUEUE_SCHEMA || 'pgboss',
  retryLimit: parseInt(process.env.QUEUE_RETRY_LIMIT || '3', 10),
  retryBackoff: process.env.QUEUE_RETRY_BACKOFF !== 'false',
  expireInSeconds: parseInt(process.env.QUEUE_EXPIRE_IN_SECONDS || '3600', 10),
}));
