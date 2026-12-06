import type { Db } from 'pg-boss';
import type { EntityManager } from 'typeorm';

/**
 * Adapts a TypeORM `EntityManager` (typically the one bound to the caller's
 * open transaction) to the `Db` interface pg-boss accepts per call, so a job
 * is enqueued in the same transaction as the caller's own writes.
 */
export function createPgBossDbAdapter(manager: EntityManager): Db {
  return {
    async executeSql(text: string, values: unknown[] = []) {
      const result: unknown = await manager.query(text, values);
      return { rows: Array.isArray(result) ? result : [] };
    },
  };
}
