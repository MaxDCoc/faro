import { createWebhook, enqueueNotification, claimJobs, type Pool } from '@faro/db';
import { createTestDb, makeMonitor, type TestDb } from '@faro/db/testing';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { createLogger } from '../src/logger';
import { CheckRunner, OutboxRunner, schedulerTick, type Deps } from '../src/loops';
import { createMetrics } from '../src/metrics';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server: http.Server) => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const urlOf = (server: http.Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Received = { headers: http.IncomingHttpHeaders; body: any };

describe('worker pipeline (real Postgres, real HTTP target, real webhook receiver)', () => {
  let db: TestDb;
  let pool: Pool;
  let target: http.Server;
  let receiver: http.Server;
  let targetStatus = 200;
  let receiverStatuses: number[] = [];
  const received: Received[] = [];
  let deps: Deps;
  let runner: CheckRunner;
  let outbox: OutboxRunner;

  beforeAll(async () => {
    db = await createTestDb();
    pool = db.pool;

    target = http.createServer((_req, res) => res.writeHead(targetStatus).end('{"status":"ok"}'));
    await listen(target);

    receiver = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body: JSON.parse(raw) });
        res.writeHead(receiverStatuses.shift() ?? 200).end();
      });
    });
    await listen(receiver);

    const config = loadConfig({
      DATABASE_URL: db.url,
      WORKER_ID: 'test-worker',
      LOG_LEVEL: 'silent',
      WORKER_CONCURRENCY: '5',
      CHECK_MAX_ATTEMPTS: '2',
      CHECK_RETRY_DELAY_MS: '50',
      OUTBOX_BACKOFF_BASE_MS: '1000',
    });
    deps = { pool, config, log: createLogger('silent', 'test-worker'), metrics: createMetrics(pool) };
    runner = new CheckRunner(deps);
    outbox = new OutboxRunner(deps);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => target.close(() => resolve()));
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await db.drop();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE monitors, webhook_endpoints RESTART IDENTITY CASCADE');
    received.length = 0;
    receiverStatuses = [];
    targetStatus = 200;
  });

  /** One scheduled check: the scheduler enqueues it, the runner executes every attempt (retries included). */
  async function oneCheckCycle() {
    await pool.query('UPDATE monitors SET next_run_at = now()');
    await schedulerTick(deps);
    for (let attempt = 1; attempt <= deps.config.checkMaxAttempts; attempt++) {
      await pool.query('UPDATE check_jobs SET run_at = now()');
      await runner.tick();
      await runner.idle();
    }
  }

  const openIncidents = async () => (await pool.query('SELECT 1 FROM incidents WHERE resolved_at IS NULL')).rows.length;

  it('opens an incident after three failed checks, delivers one webhook, then resolves and says so', async () => {
    targetStatus = 503;
    await makeMonitor(pool, {
      kind: 'http',
      name: 'Payments',
      timeoutMs: 2000,
      failureThreshold: 3,
      recoveryThreshold: 2,
      config: { url: `${urlOf(target)}/health` },
    });
    await createWebhook(pool, { name: 'ops', url: `${urlOf(receiver)}/hook`, format: 'slack' });

    await oneCheckCycle();
    await oneCheckCycle();
    expect(await openIncidents()).toBe(0); // two failures are not an incident yet
    await oneCheckCycle();
    expect(await openIncidents()).toBe(1);

    // every scheduled check made two attempts, and only the second one counted
    const attempts = (await pool.query('SELECT counted FROM check_results ORDER BY id')).rows.map((row) => row.counted);
    expect(attempts).toEqual([false, true, false, true, false, true]);

    await outbox.tick();
    expect(received).toHaveLength(1);
    expect(received[0]!.headers['idempotency-key']).toMatch(/^incident:\d+:opened$/);
    expect(received[0]!.body.text).toContain('Payments is down');
    expect(received[0]!.body.text).toContain('HTTP 503');

    targetStatus = 200;
    await oneCheckCycle();
    expect(await openIncidents()).toBe(1); // one good check is not enough
    await oneCheckCycle();
    expect(await openIncidents()).toBe(0);

    await outbox.tick();
    expect(received).toHaveLength(2);
    expect(received[1]!.headers['idempotency-key']).toMatch(/^incident:\d+:resolved$/);
    expect(received[1]!.body.text).toContain('recovered');
  });

  it('does not count a failure that the retry recovers from', async () => {
    let calls = 0;
    const flaky = new CheckRunner({
      ...deps,
      checker: async () => (++calls === 1 ? { ok: false, latencyMs: 3, error: 'connection reset' } : { ok: true, latencyMs: 4 }),
    });
    const monitor = await makeMonitor(pool, { failureThreshold: 1 });
    await pool.query('UPDATE monitors SET next_run_at = now()');
    await schedulerTick(deps);
    for (let i = 0; i < 2; i++) {
      await pool.query('UPDATE check_jobs SET run_at = now()');
      await flaky.tick();
      await flaky.idle();
    }
    const state = (await pool.query('SELECT status, fail_streak FROM monitors WHERE id = $1', [monitor.id])).rows[0];
    expect(state).toEqual({ status: 'up', fail_streak: 0 });
    expect(await openIncidents()).toBe(0);
  });

  it('retries a failing webhook with the same idempotency key until it succeeds', async () => {
    await createWebhook(pool, { name: 'ops', url: `${urlOf(receiver)}/hook`, format: 'generic' });
    await enqueueNotification(pool, {
      id: 'incident:99:opened',
      type: 'incident.opened',
      at: new Date().toISOString(),
      monitor: { id: 'm', name: 'API' },
      incident: { id: 99, openedAt: new Date().toISOString(), resolvedAt: null, cause: 'HTTP 500' },
    });
    receiverStatuses = [500, 502]; // then 200

    await outbox.tick();
    expect(received).toHaveLength(1);
    let row = (await pool.query('SELECT status, attempts, next_attempt_at > now() AS later FROM outbox')).rows[0];
    expect(row).toEqual({ status: 'pending', attempts: 1, later: true });

    await outbox.tick(); // nothing is due yet: the backoff is respected
    expect(received).toHaveLength(1);

    await pool.query('UPDATE outbox SET next_attempt_at = now()');
    await outbox.tick();
    await pool.query('UPDATE outbox SET next_attempt_at = now()');
    await outbox.tick();

    expect(received).toHaveLength(3);
    expect(new Set(received.map((request) => request.headers['idempotency-key']))).toEqual(new Set(['incident:99:opened']));
    expect(received.map((request) => request.headers['x-faro-attempt'])).toEqual(['1', '2', '3']);
    row = (await pool.query('SELECT status, attempts FROM outbox')).rows[0];
    expect(row).toEqual({ status: 'delivered', attempts: 3 });
  });

  it('gives up immediately on a webhook that answers 404', async () => {
    await createWebhook(pool, { name: 'gone', url: `${urlOf(receiver)}/gone`, format: 'generic' });
    await enqueueNotification(pool, {
      id: 'incident:7:opened',
      type: 'incident.opened',
      at: new Date().toISOString(),
      monitor: { id: 'm', name: 'API' },
    });
    receiverStatuses = [404];

    await outbox.tick();
    await pool.query('UPDATE outbox SET next_attempt_at = now()');
    await outbox.tick();

    expect(received).toHaveLength(1);
    expect((await pool.query('SELECT status, last_error FROM outbox')).rows[0]).toEqual({ status: 'dead', last_error: 'HTTP 404' });
  });

  it('never runs more checks at the same time than its concurrency limit', async () => {
    for (let i = 0; i < 6; i++) await makeMonitor(pool, { name: `monitor ${i}` });
    await schedulerTick(deps);

    let running = 0;
    let peak = 0;
    const limited = new CheckRunner({
      ...deps,
      config: { ...deps.config, concurrency: 2 },
      checker: async () => {
        running++;
        peak = Math.max(peak, running);
        await sleep(60);
        running--;
        return { ok: true, latencyMs: 1 };
      },
    });

    while ((await pool.query('SELECT 1 FROM check_jobs')).rows.length > 0) {
      await limited.tick();
      await sleep(15);
    }
    await limited.idle();
    expect(peak).toBe(2);
    expect((await pool.query('SELECT 1 FROM check_results')).rows).toHaveLength(6);
  });

  it('recovers a check whose worker died: the lease expires and another runner finishes the job', async () => {
    const monitor = await makeMonitor(pool);
    await schedulerTick(deps);
    const [orphan] = await claimJobs(pool, 'worker-that-crashed', 1);
    expect(orphan).toBeDefined();

    const healthy = new CheckRunner({ ...deps, checker: async () => ({ ok: true, latencyMs: 2 }) });
    expect(await healthy.tick()).toBe(0); // the job is leased, so this runner leaves it alone
    await pool.query(`UPDATE check_jobs SET locked_until = now() - interval '1 second'`);
    expect(await healthy.tick()).toBe(1);
    await healthy.idle();

    expect((await pool.query('SELECT 1 FROM check_results WHERE monitor_id = $1', [monitor.id])).rows).toHaveLength(1);
    expect((await pool.query('SELECT 1 FROM check_jobs')).rows).toHaveLength(0);
  });
});
