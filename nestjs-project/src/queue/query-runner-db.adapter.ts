import type { Db } from 'pg-boss';
import type { QueryRunner } from 'typeorm';

/**
 * Lets pg-boss run its SQL on a TypeORM QueryRunner, so a job is written in
 * the caller's transaction: a rollback removes the job together with the
 * caller's own writes.
 *
 * Uses the structured result so `rows` is always the returned rows; the
 * default raw result is `[rows, rowCount]` for UPDATE/DELETE statements.
 */
export function queryRunnerDb(queryRunner: QueryRunner): Db {
  return {
    executeSql: async (text: string, values?: unknown[]) => {
      const result = await queryRunner.query(text, values, true);
      return { rows: result.records };
    },
  };
}
