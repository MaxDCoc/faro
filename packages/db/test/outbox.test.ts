import type { NotificationEvent } from '@faro/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWebhook } from '../src/admin';
import {
  claimOutbox,
  enqueueNotification,
  enqueueTestNotification,
  markDelivered,
  markFailed,
  outboxStats,
} from '../src/outbox';
import type { Pool } from '../src/pool';
import { createTestDb, type TestDb } from '../src/testing';

const event = (id: string): NotificationEvent => ({
  id,
  type: 'incident.opened',
  at: '2026-01-01T12:00:00.000Z',
  monitor: { id: 'm1', name: 'API' },
  incident: { id: 1, openedAt: '2026-01-01T11:58:00.000Z', resolvedAt: null, cause: 'HTTP 503' },
});

describe('outbox', () => {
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
    await pool.query('TRUNCATE webhook_endpoints RESTART IDENTITY CASCADE');
  });

  const hook = () => createWebhook(pool, { name: 'ops', url: 'https://example.com/hook', format: 'generic' });

  it('queues one row per enabled endpoint and treats the same event as a no-op the second time', async () => {
    await hook();
    const muted = await hook();
    await pool.query('UPDATE webhook_endpoints SET enabled = false WHERE id = $1', [muted.id]);

    expect(await enqueueNotification(pool, event('incident:1:opened'))).toBe(1);
    expect(await enqueueNotification(pool, event('incident:1:opened'))).toBe(0);
    expect((await pool.query('SELECT 1 FROM outbox')).rows).toHaveLength(1);
  });

  it('claims a due row once and counts the attempt at claim time', async () => {
    await hook();
    await enqueueNotification(pool, event('incident:1:opened'));

    const [row] = await claimOutbox(pool, 'w1', 10);
    expect(row).toMatchObject({ idempotencyKey: 'incident:1:opened', attempts: 1, url: 'https://example.com/hook', format: 'generic' });
    expect(row!.payload.monitor.name).toBe('API');
    expect(await claimOutbox(pool, 'w2', 10)).toHaveLength(0); // leased
  });

  it('never hands the same delivery to two concurrent workers', async () => {
    await hook();
    for (let i = 0; i < 30; i++) await enqueueNotification(pool, event(`incident:${i}:opened`));

    const claims = await Promise.all(Array.from({ length: 6 }, (_, i) => claimOutbox(pool, `w${i}`, 10)));
    const ids = claims.flat().map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(30);
  });

  it('reschedules a failed delivery and only retries it once it is due', async () => {
    await hook();
    await enqueueNotification(pool, event('incident:1:opened'));
    const [first] = await claimOutbox(pool, 'w1', 1);

    await markFailed(pool, first!.id, 'HTTP 500', 60_000);
    expect(await claimOutbox(pool, 'w1', 1)).toHaveLength(0);

    await pool.query('UPDATE outbox SET next_attempt_at = now()');
    const [second] = await claimOutbox(pool, 'w1', 1);
    expect(second).toMatchObject({ id: first!.id, attempts: 2 });
    expect((await pool.query('SELECT last_error FROM outbox')).rows[0].last_error).toBe('HTTP 500');
  });

  it('keeps a delivery that gave up as dead and never claims it again', async () => {
    await hook();
    await enqueueNotification(pool, event('incident:1:opened'));
    const [row] = await claimOutbox(pool, 'w1', 1);
    await markFailed(pool, row!.id, 'HTTP 404', null);

    expect((await pool.query('SELECT status FROM outbox')).rows[0].status).toBe('dead');
    await pool.query('UPDATE outbox SET next_attempt_at = now()');
    expect(await claimOutbox(pool, 'w1', 1)).toHaveLength(0);
    expect(await outboxStats(pool)).toMatchObject({ pending: 0, dead: 1 });
  });

  it('marks a successful delivery as delivered', async () => {
    await hook();
    await enqueueNotification(pool, event('incident:1:opened'));
    const [row] = await claimOutbox(pool, 'w1', 1);
    await markDelivered(pool, row!.id);

    const saved = (await pool.query('SELECT status, delivered_at FROM outbox')).rows[0];
    expect(saved.status).toBe('delivered');
    expect(saved.delivered_at).not.toBeNull();
  });

  it('queues a test notification for one endpoint', async () => {
    const endpoint = await hook();
    expect(await enqueueTestNotification(pool, endpoint.id)).toBe(true);
    expect(await enqueueTestNotification(pool, '00000000-0000-4000-8000-000000000000')).toBe(false);
    const rows = (await pool.query('SELECT event_type FROM outbox')).rows;
    expect(rows).toEqual([{ event_type: 'test' }]);
  });
});
