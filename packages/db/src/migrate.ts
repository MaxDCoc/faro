import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from './pool';

/**
 * Where the .sql files live. In development this resolves next to the source; in the bundled Docker
 * image the folder is copied elsewhere and FARO_MIGRATIONS_DIR points at it.
 */
export const MIGRATIONS_DIR = process.env.FARO_MIGRATIONS_DIR ?? fileURLToPath(new URL('../migrations', import.meta.url));

// Any constant works; every process that migrates must use the same one.
const ADVISORY_LOCK_KEY = 727_001;

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * A tiny migration runner: numbered .sql files, applied in order, each inside its own transaction,
 * recorded in `schema_migrations` with a checksum. The API and the worker both call it on startup;
 * the advisory lock makes them take turns instead of racing.
 */
export async function migrate(
  pool: Pool,
  dir: string = MIGRATIONS_DIR,
  log: (message: string) => void = () => {},
): Promise<MigrationResult> {
  const files = readdirSync(dir)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort();

  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     text        PRIMARY KEY,
        checksum    text        NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations',
    );
    const done = new Map(rows.map((row) => [row.version, row.checksum]));
    const result: MigrationResult = { applied: [], skipped: [] };

    for (const file of files) {
      // Normalise line endings so a Windows checkout and a Linux one hash the same.
      const sql = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = done.get(file);

      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(`Migration ${file} was edited after it was applied. Add a new migration instead.`);
        }
        result.skipped.push(file);
        continue;
      }

      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [file, checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
      }
      log(`applied ${file}`);
      result.applied.push(file);
    }
    return result;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {});
    client.release();
  }
}
