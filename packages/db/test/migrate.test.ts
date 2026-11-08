import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, MIGRATIONS_DIR } from '../src/migrate';
import { createPool } from '../src/pool';
import { createTestDb, type TestDb } from '../src/testing';

describe('migrate', () => {
  let db: TestDb;
  let dir: string;

  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
    dir = mkdtempSync(join(tmpdir(), 'faro-migrations-'));
  });

  afterAll(async () => {
    await db.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('applies the real migrations once and skips them the second time', async () => {
    const first = await migrate(db.pool, MIGRATIONS_DIR);
    expect(first.applied).toContain('0001_init.sql');

    const second = await migrate(db.pool, MIGRATIONS_DIR);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain('0001_init.sql');

    const { rows } = await db.pool.query(`SELECT to_regclass('public.monitors') AS monitors, to_regclass('public.outbox') AS outbox`);
    expect(rows[0].monitors).not.toBeNull();
    expect(rows[0].outbox).not.toBeNull();
  });

  it('refuses to run when an applied migration was edited', async () => {
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE edited_check (a int);');
    await migrate(db.pool, dir);

    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE edited_check (a int, b int);');
    await expect(migrate(db.pool, dir)).rejects.toThrow(/edited after it was applied/);
  });

  it('rolls a failing migration back completely', async () => {
    const failing = mkdtempSync(join(tmpdir(), 'faro-migrations-fail-'));
    try {
      writeFileSync(join(failing, '0001_bad.sql'), 'CREATE TABLE half_done (a int); SELECT * FROM table_that_does_not_exist;');
      await expect(migrate(db.pool, failing)).rejects.toThrow(/0001_bad.sql failed/);

      const { rows } = await db.pool.query(`SELECT to_regclass('public.half_done') AS half_done`);
      expect(rows[0].half_done).toBeNull();
      const recorded = await db.pool.query(`SELECT 1 FROM schema_migrations WHERE version = '0001_bad.sql'`);
      expect(recorded.rows).toHaveLength(0);
    } finally {
      rmSync(failing, { recursive: true, force: true });
    }
  });

  it('lets two processes start at the same time without applying anything twice', async () => {
    const empty = await createTestDb({ migrated: false });
    const other = createPool(empty.url, { max: 2 });
    try {
      const [a, b] = await Promise.all([migrate(empty.pool, MIGRATIONS_DIR), migrate(other, MIGRATIONS_DIR)]);
      expect(a.applied.length + b.applied.length).toBe(a.applied.length + a.skipped.length);
      expect(a.applied.includes('0001_init.sql') !== b.applied.includes('0001_init.sql')).toBe(true);
    } finally {
      await other.end();
      await empty.drop();
    }
  });
});
