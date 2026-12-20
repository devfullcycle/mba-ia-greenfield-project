import type { Queue } from 'pg-boss';

export const PG_BOSS = Symbol('PG_BOSS');

/** pg-boss schema when PG_BOSS_SCHEMA is not set (the tests use their own). */
export const PG_BOSS_DEFAULT_SCHEMA = 'pgboss';

/** Valid PostgreSQL identifier for the pg-boss schema (unquoted, lowercase). */
export const PG_BOSS_SCHEMA_PATTERN = /^[a-z_][a-z0-9_]*$/;

/** Identifies pg-boss connections in pg_stat_activity. */
export const PG_BOSS_APPLICATION_NAME = 'streamtube-pgboss';

export const QUEUE_NAMES = {
  VIDEO_PROCESSING: 'video-processing',
  VIDEO_PROCESSING_DLQ: 'video-processing-dlq',
  VIDEO_UPLOAD_RECONCILE: 'video-upload-reconcile',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/**
 * Queues created on startup, in order: a dead letter queue must exist before
 * a queue can reference it.
 */
export const QUEUE_DEFINITIONS: ReadonlyArray<{
  name: QueueName;
  options: Omit<Queue, 'name'>;
}> = [
  { name: QUEUE_NAMES.VIDEO_PROCESSING_DLQ, options: {} },
  {
    name: QUEUE_NAMES.VIDEO_PROCESSING,
    options: {
      deadLetter: QUEUE_NAMES.VIDEO_PROCESSING_DLQ,
      retryLimit: 2,
      retryBackoff: true,
      expireInSeconds: 7200,
      heartbeatSeconds: 120,
    },
  },
  { name: QUEUE_NAMES.VIDEO_UPLOAD_RECONCILE, options: {} },
];
