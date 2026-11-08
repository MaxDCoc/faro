import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createApiKey,
  createWebhook,
  deleteWebhook,
  ensureApiKey,
  listApiKeys,
  listWebhooks,
  revokeApiKey,
  verifyApiKey,
} from '../src/admin';
import { deleteMonitor, getMonitor, isUniqueViolation, scheduleNow, updateMonitor } from '../src/monitors';
import type { Pool } from '../src/pool';
import { createTestDb, makeMonitor, type TestDb } from '../src/testing';

describe('admin data access', () => {
  let db: TestDb;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTestDb();
    pool = db.pool;
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE monitors, webhook_endpoints, api_keys RESTART IDENTITY CASCADE');
  });

  describe('API keys', () => {
    it('shows the key once and stores only its hash', async () => {
      const { key, view } = await createApiKey(pool, 'laptop');
      expect(key).toMatch(/^faro_[A-Za-z0-9_-]{32}$/);
      expect(view.prefix).toBe(key.slice(0, 11));

      const stored = (await pool.query('SELECT row_to_json(k)::text AS json FROM api_keys k')).rows[0].json as string;
      expect(stored).not.toContain(key);
      expect(stored).not.toContain(key.slice(11)); // not even the secret part
    });

    it('accepts a valid key, rejects a wrong one and a revoked one', async () => {
      const { key, view } = await createApiKey(pool, 'laptop');
      expect(await verifyApiKey(pool, key)).toEqual({ id: view.id, name: 'laptop' });
      expect(await verifyApiKey(pool, `${key}x`)).toBeNull();
      expect(await verifyApiKey(pool, 'faro_nope')).toBeNull();

      expect(await revokeApiKey(pool, view.id)).toBe(true);
      expect(await verifyApiKey(pool, key)).toBeNull();
      expect(await revokeApiKey(pool, view.id)).toBe(false);
    });

    it('records when a key was last used', async () => {
      const { key } = await createApiKey(pool, 'laptop');
      expect((await listApiKeys(pool))[0]!.lastUsedAt).toBeNull();
      await verifyApiKey(pool, key);
      expect((await listApiKeys(pool))[0]!.lastUsedAt).not.toBeNull();
    });

    it('seeds a known key idempotently', async () => {
      await ensureApiKey(pool, 'demo key', 'faro_demo_key_for_tests');
      await ensureApiKey(pool, 'demo key', 'faro_demo_key_for_tests');
      expect(await listApiKeys(pool)).toHaveLength(1);
      expect(await verifyApiKey(pool, 'faro_demo_key_for_tests')).not.toBeNull();
    });
  });

  describe('webhooks', () => {
    it('creates, lists and deletes endpoints', async () => {
      const hook = await createWebhook(pool, { name: 'ops', url: 'https://example.com/h', format: 'discord' });
      expect(await listWebhooks(pool)).toMatchObject([{ id: hook.id, name: 'ops', format: 'discord', enabled: true }]);
      expect(await deleteWebhook(pool, hook.id)).toBe(true);
      expect(await listWebhooks(pool)).toHaveLength(0);
    });
  });

  describe('monitors', () => {
    it('rejects a duplicate name, ignoring case, with a recognisable error', async () => {
      await makeMonitor(pool, { name: 'API' });
      const error = await makeMonitor(pool, { name: 'api' }).catch((e: unknown) => e);
      expect(isUniqueViolation(error)).toBe(true);
    });

    it('updates only the fields it is given', async () => {
      const monitor = await makeMonitor(pool, { name: 'API' });
      const updated = await updateMonitor(pool, monitor.id, { description: 'edge', failureThreshold: 5 });
      expect(updated).toMatchObject({ name: 'API', description: 'edge', failureThreshold: 5, intervalSeconds: 10 });
    });

    it('updates the config of a monitor', async () => {
      const monitor = await makeMonitor(pool);
      const updated = await updateMonitor(pool, monitor.id, { config: { host: 'db.internal', port: 5433 } });
      expect(updated!.config).toEqual({ host: 'db.internal', port: 5433 });
    });

    it('returns null for an unknown id and false when deleting it', async () => {
      const missing = '00000000-0000-4000-8000-000000000000';
      expect(await getMonitor(pool, missing)).toBeNull();
      expect(await updateMonitor(pool, missing, { enabled: false })).toBeNull();
      expect(await deleteMonitor(pool, missing)).toBe(false);
    });

    it('makes a monitor due right now', async () => {
      const monitor = await makeMonitor(pool);
      await pool.query(`UPDATE monitors SET next_run_at = now() + interval '1 hour' WHERE id = $1`, [monitor.id]);
      expect(await scheduleNow(pool, monitor.id)).toBe(true);
      const { rows } = await pool.query('SELECT next_run_at <= now() AS due FROM monitors WHERE id = $1', [monitor.id]);
      expect(rows[0].due).toBe(true);
    });

    it('deletes a monitor together with its history', async () => {
      const monitor = await makeMonitor(pool);
      await pool.query(`INSERT INTO check_results (monitor_id, checked_at, ok, counted) VALUES ($1, now(), true, true)`, [monitor.id]);
      expect(await deleteMonitor(pool, monitor.id)).toBe(true);
      expect((await pool.query('SELECT 1 FROM check_results')).rows).toHaveLength(0);
    });
  });
});
