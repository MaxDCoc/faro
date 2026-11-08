import pg from 'pg';

// Postgres bigint (OID 20) arrives as a string by default. Our ids and counters stay far below 2^53.
pg.types.setTypeParser(20, (value: string) => Number(value));

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

/** Anything that can run a query: the pool, or a client inside a transaction. */
export interface Queryable {
  query<R extends pg.QueryResultRow = any>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

export const DEFAULT_DATABASE_URL = 'postgres://faro:faro@localhost:5433/faro';

export interface PoolOptions {
  max?: number;
  applicationName?: string;
}

export function createPool(
  connectionString: string = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  opts: PoolOptions = {},
): Pool {
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? 10,
    application_name: opts.applicationName ?? 'faro',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // An error on an idle connection (for example a Postgres restart) must not crash the process.
  // The pool drops that client and the next query opens a fresh one.
  pool.on('error', () => {});
  return pool;
}

/** BEGIN / COMMIT around `fn` on a single connection; ROLLBACK and rethrow on any error. */
export async function withTransaction<T>(pool: Pool, fn: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // the connection is already broken; releasing it below discards it
    }
    throw error;
  } finally {
    client.release();
  }
}

/** snake_case columns -> camelCase properties (top level only; JSONB contents are left alone). */
export function camelize<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  return out as T;
}
