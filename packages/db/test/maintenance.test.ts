import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prune, rollupRecent } from '../src/maintenance';
import type { Pool } from '../src/pool';
import { getStatusPage } from '../src/status';
import { createTestDb, makeMonitor, type TestDb } from '../src/testing';

describe('rollups, retention and the status page query', () => {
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
    await pool.query('TRUNCATE monitors RESTART IDENTITY CASCADE');
  });

  async function insertResult(monitorId: string, ago: string, ok: boolean, counted = true, latency = 20) {
    await pool.query(
      `INSERT INTO check_results (monitor_id, attempt, checked_at, ok, latency_ms, counted)
       VALUES ($1, 1, now() - $2::interval, $3, $4, $5)`,
      [monitorId, ago, ok, ok ? latency : null, counted],
    );
  }

  describe('rollupRecent', () => {
    it('counts only the results that fed the state machine, per UTC day', async () => {
      const monitor = await makeMonitor(pool);
      for (let i = 0; i < 4; i++) await insertResult(monitor.id, '1 minute', true);
      await insertResult(monitor.id, '1 minute', false); // counted failure
      await insertResult(monitor.id, '1 minute', false, false); // retried attempt: must not count
      for (let i = 0; i < 3; i++) await insertResult(monitor.id, '1 day 1 minute', true);

      await rollupRecent(pool);

      const rows = (
        await pool.query('SELECT total, ok, latency_sum_ms FROM daily_rollups WHERE monitor_id = $1 ORDER BY day', [monitor.id])
      ).rows;
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ total: 3, ok: 3 });
      expect(rows[1]).toMatchObject({ total: 5, ok: 4, latency_sum_ms: 80 });
    });

    it('is idempotent: running it twice gives the same numbers', async () => {
      const monitor = await makeMonitor(pool);
      for (let i = 0; i < 3; i++) await insertResult(monitor.id, '1 minute', true);

      await rollupRecent(pool);
      const once = (await pool.query('SELECT total, ok FROM daily_rollups')).rows;
      await rollupRecent(pool);
      const twice = (await pool.query('SELECT total, ok FROM daily_rollups')).rows;
      expect(twice).toEqual(once);
    });

    it('leaves older rollups alone (the long-term history survives pruning)', async () => {
      const monitor = await makeMonitor(pool);
      await pool.query(`INSERT INTO daily_rollups (monitor_id, day, total, ok) VALUES ($1, current_date - 40, 100, 99)`, [monitor.id]);
      await rollupRecent(pool);
      const old = (await pool.query('SELECT total, ok FROM daily_rollups WHERE day = current_date - 40')).rows;
      expect(old).toEqual([{ total: 100, ok: 99 }]);
    });
  });

  describe('prune', () => {
    it('deletes old raw results and keeps recent ones', async () => {
      const monitor = await makeMonitor(pool);
      await insertResult(monitor.id, '40 days', true);
      await insertResult(monitor.id, '1 hour', true);

      const result = await prune(pool, { resultDays: 30, outboxDays: 14 });
      expect(result.results).toBe(1);
      expect((await pool.query('SELECT 1 FROM check_results')).rows).toHaveLength(1);
    });
  });

  describe('getStatusPage', () => {
    it('assembles 90 days, recent latency (oldest first), uptime and incidents in one payload', async () => {
      const up = await makeMonitor(pool, { name: 'API' });
      const down = await makeMonitor(pool, { name: 'Payments' });
      await pool.query(`UPDATE monitors SET status = 'up', last_latency_ms = 31, status_since = now() - interval '2 days' WHERE id = $1`, [up.id]);
      await pool.query(`UPDATE monitors SET status = 'down', fail_streak = 4 WHERE id = $1`, [down.id]);

      await pool.query(
        `INSERT INTO daily_rollups (monitor_id, day, total, ok) VALUES ($1, current_date - 1, 1000, 990), ($1, current_date - 2, 1000, 1000)`,
        [up.id],
      );
      await insertResult(up.id, '3 minutes', true, true, 10);
      await insertResult(up.id, '2 minutes', true, true, 20);
      await insertResult(up.id, '1 minute', false);
      await pool.query(`INSERT INTO incidents (monitor_id, opened_at, cause) VALUES ($1, now() - interval '1 hour', 'HTTP 503')`, [down.id]);
      await pool.query(
        `INSERT INTO incidents (monitor_id, opened_at, resolved_at, cause) VALUES ($1, now() - interval '5 days', now() - interval '5 days' + interval '10 minutes', 'timeout')`,
        [up.id],
      );
      await pool.query(`INSERT INTO incidents (monitor_id, opened_at, resolved_at, cause) VALUES ($1, now() - interval '60 days', now() - interval '59 days', 'old')`, [up.id]);

      const page = await getStatusPage(pool, { title: 'Test status', demoNotice: 'demo' });

      expect(page).toMatchObject({ title: 'Test status', demoNotice: 'demo', overall: 'partial_outage' });
      expect(page.monitors.map((monitor) => monitor.name)).toEqual(['API', 'Payments']);

      const api = page.monitors[0]!;
      expect(api.days).toHaveLength(90);
      expect(api.uptime90d).toBeCloseTo((1990 / 2000) * 100, 8);
      expect(api.status).toBe('operational');
      expect(api.latencyMs).toBe(31);
      expect(api.recent.map((point) => point.ok)).toEqual([true, true, false]);
      expect(api.recent[0]!.latencyMs).toBe(10);

      expect(page.monitors[1]!.status).toBe('down');

      // open incident first, then the recent resolved one; the 60-day-old one is out of range
      expect(page.incidents.map((incident) => incident.cause)).toEqual(['HTTP 503', 'timeout']);
      expect(page.incidents[0]!.resolvedAt).toBeNull();
    });

    it('hides private and paused monitors', async () => {
      await makeMonitor(pool, { name: 'Visible' });
      await makeMonitor(pool, { name: 'Private', isPublic: false });
      await makeMonitor(pool, { name: 'Paused', enabled: false });
      const page = await getStatusPage(pool, { title: 'x' });
      expect(page.monitors.map((monitor) => monitor.name)).toEqual(['Visible']);
    });

    it('does not leak monitor targets', async () => {
      await makeMonitor(pool, { name: 'Internal', kind: 'http', config: { url: 'https://internal.example/secret-path' } });
      const page = await getStatusPage(pool, { title: 'x' });
      expect(JSON.stringify(page)).not.toContain('secret-path');
    });

    it('works with no monitors at all', async () => {
      const page = await getStatusPage(pool, { title: 'Empty' });
      expect(page).toMatchObject({ overall: 'unknown', monitors: [], incidents: [] });
    });
  });
});
