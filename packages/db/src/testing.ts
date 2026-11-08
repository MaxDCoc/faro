import { createMonitorSchema } from '@faro/core';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { migrate } from './migrate';
import { createMonitor } from './monitors';
import { createPool, type Pool, type Queryable } from './pool';

/** A Postgres superuser connection used only to create and drop throwaway databases. */
export const TEST_ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://faro:faro@localhost:5433/postgres';

export type TestDb = {
  pool: Pool;
  url: string;
  drop(): Promise<void>;
};

/**
 * Creates a brand new database (migrated unless `migrated: false`). Every test file gets its own,
 * so test files can run in parallel and never see each other's rows.
 */
export async function createTestDb(opts: { migrated?: boolean } = {}): Promise<TestDb> {
  const name = `faro_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: TEST_ADMIN_URL });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach Postgres for the integration tests (${(error as Error).message}). ` +
        `Start it with "npm run db:up" (Docker) or "npm run db:embedded" (no Docker), or set TEST_DATABASE_ADMIN_URL.`,
    );
  }
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(TEST_ADMIN_URL);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString(), { max: 8, applicationName: 'faro-test' });
  if (opts.migrated !== false) await migrate(pool);

  return {
    pool,
    url: url.toString(),
    async drop() {
      await pool.end();
      const cleanup = new pg.Client({ connectionString: TEST_ADMIN_URL });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

/** A valid monitor with test-friendly defaults (10 s interval, nothing listening on port 9). */
export async function makeMonitor(db: Queryable, overrides: Record<string, unknown> = {}) {
  const input = createMonitorSchema.parse({
    kind: 'tcp',
    name: `monitor-${randomBytes(3).toString('hex')}`,
    intervalSeconds: 10,
    timeoutMs: 1000,
    config: { host: '127.0.0.1', port: 9 },
    ...overrides,
  });
  return createMonitor(db, input);
}
