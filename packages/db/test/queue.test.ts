import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listenForEvents } from '../src/events';
import { createWebhook } from '../src/admin';
import type { Pool } from '../src/pool';
import { claimJobs, enqueueDue, queueStats, recordAttempt } from '../src/queue';
import { createTestDb, makeMonitor, type TestDb } from '../src/testing';
import type { CheckOutcome } from '../src/types';
import type { LiveEvent } from '@faro/core';

const OK: CheckOutcome = { ok: true, latencyMs: 12, statusCode: 200 };
const FAIL: CheckOutcome = { ok: false, latencyMs: null, statusCode: 503, error: 'HTTP 503 (expected 200-299)' };

describe('job queue', () => {
  let db: TestDb;
  let pool: Pool;
  /** Strictly increasing check times, so the state machine never sees an "old" observation. */
  let clock = Date.UTC(2026, 0, 1);
  const tick = () => new Date((clock += 10_000));

  beforeAll(async () => {
    db = await createTestDb();
    pool = db.pool;
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE monitors, webhook_endpoints RESTART IDENTITY CASCADE');
  });

  /** Makes the monitor due, schedules it, claims its job and records `outcome` as one finished check. */
  async function runCheck(monitorId: string, outcome: CheckOutcome, opts: { startedAt?: Date; maxAttempts?: number } = {}) {
    await pool.query('UPDATE monitors SET next_run_at = now() WHERE id = $1', [monitorId]);
    await enqueueDue(pool);
    await pool.query('UPDATE check_jobs SET run_at = now() WHERE monitor_id = $1', [monitorId]);
    const jobs = await claimJobs(pool, 'w1', 100);
    const job = jobs.find((candidate) => candidate.monitorId === monitorId)!;
    return recordAttempt(pool, job, 'w1', outcome, {
      maxAttempts: opts.maxAttempts ?? 1,
      retryDelayMs: 1000,
      startedAt: opts.startedAt ?? tick(),
    });
  }

  describe('enqueueDue', () => {
    it('creates one job per due monitor and nothing while that job is in flight', async () => {
      await makeMonitor(pool);
      await makeMonitor(pool);
      expect(await enqueueDue(pool)).toBe(2);
      expect(await enqueueDue(pool)).toBe(0);
      expect((await pool.query('SELECT count(*)::int AS n FROM check_jobs')).rows[0].n).toBe(2);
    });

    it('skips paused monitors and monitors that are not due yet', async () => {
      await makeMonitor(pool, { enabled: false });
      const later = await makeMonitor(pool);
      await pool.query(`UPDATE monitors SET next_run_at = now() + interval '1 hour' WHERE id = $1`, [later.id]);
      expect(await enqueueDue(pool)).toBe(0);
    });

    it('schedules the next run one jittered interval ahead', async () => {
      const monitor = await makeMonitor(pool, { intervalSeconds: 10 });
      await enqueueDue(pool, { rng: () => 0, jitterRatio: 0.1 });
      const { rows } = await pool.query(
        `SELECT EXTRACT(EPOCH FROM (next_run_at - now()))::float8 AS ahead FROM monitors WHERE id = $1`,
        [monitor.id],
      );
      expect(rows[0].ahead).toBeGreaterThan(8.5);
      expect(rows[0].ahead).toBeLessThan(9.5);
    });

    it('runs once, not once per missed slot, after a long pause', async () => {
      const monitor = await makeMonitor(pool, { intervalSeconds: 10 });
      await pool.query(`UPDATE monitors SET next_run_at = now() - interval '1 hour' WHERE id = $1`, [monitor.id]);
      expect(await enqueueDue(pool)).toBe(1);
      const { rows } = await pool.query('SELECT next_run_at > now() AS in_future FROM monitors WHERE id = $1', [monitor.id]);
      expect(rows[0].in_future).toBe(true);
    });

    it('removes queued jobs of a monitor that was paused', async () => {
      const monitor = await makeMonitor(pool);
      await enqueueDue(pool);
      await pool.query('UPDATE monitors SET enabled = false WHERE id = $1', [monitor.id]);
      await enqueueDue(pool);
      expect((await pool.query('SELECT count(*)::int AS n FROM check_jobs')).rows[0].n).toBe(0);
    });
  });

  describe('claimJobs', () => {
    it('hands every job to exactly one of many concurrent workers', async () => {
      for (let i = 0; i < 40; i++) await makeMonitor(pool, { name: `monitor ${i}` });
      expect(await enqueueDue(pool)).toBe(40);

      const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => claimJobs(pool, `worker-${i}`, 10)));
      const ids = claims.flat().map((job) => job.id);
      expect(new Set(ids).size).toBe(ids.length); // nobody got the same job twice
      expect(ids).toHaveLength(40); // and nothing was left behind
    });

    it('does not hand out a leased job until the lease has expired', async () => {
      await makeMonitor(pool);
      await enqueueDue(pool);
      const [first] = await claimJobs(pool, 'a', 5);
      expect(first).toBeDefined();
      expect(await claimJobs(pool, 'b', 5)).toHaveLength(0);

      await pool.query(`UPDATE check_jobs SET locked_until = now() - interval '1 second'`);
      const [second] = await claimJobs(pool, 'b', 5);
      expect(second!.id).toBe(first!.id);
    });

    it('returns the monitor configuration the worker needs', async () => {
      const monitor = await makeMonitor(pool, { config: { host: 'db.internal', port: 5432 } });
      await enqueueDue(pool);
      const [job] = await claimJobs(pool, 'a', 1);
      expect(job!.monitor).toMatchObject({ id: monitor.id, kind: 'tcp', config: { host: 'db.internal', port: 5432 } });
    });

    it('never claims more than the limit', async () => {
      for (let i = 0; i < 5; i++) await makeMonitor(pool, { name: `m${i}` });
      await enqueueDue(pool);
      expect(await claimJobs(pool, 'a', 2)).toHaveLength(2);
      expect(await claimJobs(pool, 'a', 0)).toHaveLength(0);
    });
  });

  describe('recordAttempt', () => {
    it('stores a counted result, marks the monitor up and removes the job', async () => {
      const monitor = await makeMonitor(pool);
      const result = await runCheck(monitor.id, OK);
      expect(result).toMatchObject({ kind: 'recorded', status: 'operational' });

      const state = (await pool.query('SELECT status, last_latency_ms FROM monitors WHERE id = $1', [monitor.id])).rows[0];
      expect(state).toMatchObject({ status: 'up', last_latency_ms: 12 });
      const results = (await pool.query('SELECT ok, counted, latency_ms FROM check_results')).rows;
      expect(results).toEqual([{ ok: true, counted: true, latency_ms: 12 }]);
      expect((await pool.query('SELECT count(*)::int AS n FROM check_jobs')).rows[0].n).toBe(0);
    });

    it('retries a failed check before counting it', async () => {
      const monitor = await makeMonitor(pool);
      await enqueueDue(pool);
      let [job] = await claimJobs(pool, 'w1', 5);
      const first = await recordAttempt(pool, job!, 'w1', FAIL, { maxAttempts: 2, retryDelayMs: 60_000, startedAt: tick() });
      expect(first.kind).toBe('retry');

      // the retry waits for its delay
      expect(await claimJobs(pool, 'w1', 5)).toHaveLength(0);
      await pool.query('UPDATE check_jobs SET run_at = now()');
      [job] = await claimJobs(pool, 'w1', 5);
      expect(job!.attempt).toBe(2);

      const second = await recordAttempt(pool, job!, 'w1', OK, { maxAttempts: 2, retryDelayMs: 1000, startedAt: tick() });
      expect(second.kind).toBe('recorded');

      const attempts = (await pool.query('SELECT attempt, ok, counted FROM check_results ORDER BY attempt')).rows;
      expect(attempts).toEqual([
        { attempt: 1, ok: false, counted: false },
        { attempt: 2, ok: true, counted: true },
      ]);
      const state = (await pool.query('SELECT status, fail_streak FROM monitors WHERE id = $1', [monitor.id])).rows[0];
      expect(state).toEqual({ status: 'up', fail_streak: 0 }); // the first failure never counted
    });

    it('counts the failure once the retries are used up', async () => {
      const monitor = await makeMonitor(pool);
      await enqueueDue(pool);
      let [job] = await claimJobs(pool, 'w1', 5);
      await recordAttempt(pool, job!, 'w1', FAIL, { maxAttempts: 2, retryDelayMs: 1000, startedAt: tick() });
      await pool.query('UPDATE check_jobs SET run_at = now()');
      [job] = await claimJobs(pool, 'w1', 5);
      const last = await recordAttempt(pool, job!, 'w1', FAIL, { maxAttempts: 2, retryDelayMs: 1000, startedAt: tick() });
      expect(last).toMatchObject({ kind: 'recorded', status: 'unknown' });
      const state = (await pool.query('SELECT fail_streak FROM monitors WHERE id = $1', [monitor.id])).rows[0];
      expect(state.fail_streak).toBe(1);
    });

    it('opens one incident after N failures, queues one notification per enabled webhook, and resolves after M successes', async () => {
      const hook = await createWebhook(pool, { name: 'ops', url: 'http://localhost:1/hook', format: 'slack' });
      const off = await createWebhook(pool, { name: 'muted', url: 'http://localhost:1/other', format: 'discord' });
      await pool.query('UPDATE webhook_endpoints SET enabled = false WHERE id = $1', [off.id]);
      const monitor = await makeMonitor(pool, { failureThreshold: 3, recoveryThreshold: 2 });

      await runCheck(monitor.id, FAIL);
      await runCheck(monitor.id, FAIL);
      expect((await pool.query('SELECT 1 FROM incidents')).rows).toHaveLength(0);

      await runCheck(monitor.id, FAIL);
      const opened = (await pool.query('SELECT id, resolved_at, cause FROM incidents')).rows;
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({ resolved_at: null, cause: 'HTTP 503 (expected 200-299)' });

      // more failures: still one incident and one notification
      await runCheck(monitor.id, FAIL);
      expect((await pool.query('SELECT 1 FROM incidents')).rows).toHaveLength(1);
      const queued = (await pool.query('SELECT endpoint_id, event_type, idempotency_key FROM outbox')).rows;
      expect(queued).toEqual([
        { endpoint_id: hook.id, event_type: 'incident.opened', idempotency_key: `incident:${opened[0].id}:opened` },
      ]);

      await runCheck(monitor.id, OK);
      expect((await pool.query('SELECT resolved_at FROM incidents')).rows[0].resolved_at).toBeNull();
      await runCheck(monitor.id, OK);
      expect((await pool.query('SELECT resolved_at FROM incidents')).rows[0].resolved_at).not.toBeNull();
      const types = (await pool.query('SELECT event_type FROM outbox ORDER BY id')).rows.map((row) => row.event_type);
      expect(types).toEqual(['incident.opened', 'incident.resolved']);
    });

    it('discards the result of a worker whose lease was taken over', async () => {
      const monitor = await makeMonitor(pool);
      await enqueueDue(pool);
      const [jobA] = await claimJobs(pool, 'A', 1);
      await pool.query(`UPDATE check_jobs SET locked_until = now() - interval '1 second'`);
      const [jobB] = await claimJobs(pool, 'B', 1);
      expect(jobB!.id).toBe(jobA!.id);

      const late = await recordAttempt(pool, jobA!, 'A', FAIL, { maxAttempts: 1, retryDelayMs: 1000, startedAt: tick() });
      expect(late.kind).toBe('lost');
      expect((await pool.query('SELECT 1 FROM check_results')).rows).toHaveLength(0);

      const fresh = await recordAttempt(pool, jobB!, 'B', OK, { maxAttempts: 1, retryDelayMs: 1000, startedAt: tick() });
      expect(fresh.kind).toBe('recorded');
      expect((await pool.query('SELECT status FROM monitors WHERE id = $1', [monitor.id])).rows[0].status).toBe('up');
    });

    it('ignores a result that is older than the last one applied', async () => {
      const monitor = await makeMonitor(pool);
      const newer = new Date(clock + 1_000_000);
      await runCheck(monitor.id, OK, { startedAt: newer });
      const stale = await runCheck(monitor.id, FAIL, { startedAt: new Date(newer.getTime() - 5_000) });
      expect(stale).toMatchObject({ kind: 'recorded', ignored: true });
      const state = (await pool.query('SELECT status, fail_streak FROM monitors WHERE id = $1', [monitor.id])).rows[0];
      expect(state).toEqual({ status: 'up', fail_streak: 0 });
    });
  });

  describe('queueStats', () => {
    it('reports the age of the oldest due job as lag', async () => {
      await makeMonitor(pool);
      await enqueueDue(pool);
      await pool.query(`UPDATE check_jobs SET run_at = now() - interval '30 seconds'`);
      const stats = await queueStats(pool);
      expect(stats.depth).toBe(1);
      expect(stats.lagSeconds).toBeGreaterThan(29);
    });

    it('is zero when nothing is waiting', async () => {
      expect(await queueStats(pool)).toEqual({ depth: 0, running: 0, lagSeconds: 0 });
    });
  });

  describe('live events', () => {
    it('publishes check and incident events through NOTIFY when a check commits', async () => {
      const received: LiveEvent[] = [];
      let ready!: () => void;
      const listening = new Promise<void>((resolve) => (ready = resolve));
      const listener = listenForEvents(db.url, (event) => received.push(event), {
        info: () => ready(),
        warn: () => {},
      });
      try {
        await listening;
        const monitor = await makeMonitor(pool, { failureThreshold: 1 });
        await runCheck(monitor.id, FAIL);

        const deadline = Date.now() + 5000;
        while (received.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));

        expect(received.map((event) => event.type)).toEqual(['check', 'incident']);
        expect(received[0]).toMatchObject({ type: 'check', monitorId: monitor.id, ok: false, status: 'down' });
        expect(received[1]).toMatchObject({ type: 'incident', action: 'opened', monitorId: monitor.id });
      } finally {
        await listener.close();
      }
    });
  });
});
