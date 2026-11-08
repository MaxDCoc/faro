import type { NotificationEvent, WebhookFormat } from '@faro/core';
import type { Pool, Queryable } from './pool';

/**
 * Transactional outbox. When an incident opens or resolves, the same transaction that changes the
 * incident also inserts one row per enabled webhook. Either both happen or neither does, so we can
 * never lose a notification because the process died between "update incident" and "send message".
 * A separate loop delivers the rows at-least-once; the unique (endpoint, key) pair makes the
 * *queueing* idempotent and the Idempotency-Key header lets receivers de-duplicate *delivery*.
 */
export async function enqueueNotification(db: Queryable, event: NotificationEvent): Promise<number> {
  const { rowCount } = await db.query(
    `INSERT INTO outbox (endpoint_id, event_type, idempotency_key, payload)
     SELECT id, $1, $2, $3::jsonb FROM webhook_endpoints WHERE enabled
     ON CONFLICT (endpoint_id, idempotency_key) DO NOTHING`,
    [event.type, event.id, JSON.stringify(event)],
  );
  return rowCount ?? 0;
}

/** Queues a harmless "test" event for one endpoint so an admin can check the wiring. */
export async function enqueueTestNotification(db: Queryable, webhookId: string): Promise<boolean> {
  const stamp = Date.now();
  const event: NotificationEvent = {
    id: `test:${webhookId}:${stamp}`,
    type: 'test',
    at: new Date(stamp).toISOString(),
    monitor: { id: 'test', name: 'Example monitor' },
  };
  const { rowCount } = await db.query(
    `INSERT INTO outbox (endpoint_id, event_type, idempotency_key, payload)
     SELECT id, $2, $3, $4::jsonb FROM webhook_endpoints WHERE id = $1
     ON CONFLICT (endpoint_id, idempotency_key) DO NOTHING`,
    [webhookId, event.type, event.id, JSON.stringify(event)],
  );
  return (rowCount ?? 0) > 0;
}

export type OutboxRow = {
  id: number;
  endpointId: string;
  eventType: string;
  idempotencyKey: string;
  payload: NotificationEvent;
  attempts: number;
  url: string;
  format: WebhookFormat;
};

/**
 * Claims due deliveries. `attempts` is incremented at claim time, so a delivery that crashes the
 * worker still counts and a poison message cannot be retried forever.
 */
export async function claimOutbox(pool: Pool, workerId: string, limit: number, leaseMs = 30_000): Promise<OutboxRow[]> {
  if (limit <= 0) return [];
  const { rows } = await pool.query(
    `WITH picked AS (
       SELECT o.id
         FROM outbox o
        WHERE o.status = 'pending'
          AND o.next_attempt_at <= now()
          AND (o.locked_until IS NULL OR o.locked_until < now())
        ORDER BY o.next_attempt_at
        LIMIT $1
        FOR UPDATE OF o SKIP LOCKED
     )
     UPDATE outbox o
        SET locked_by = $2,
            locked_until = now() + $3 * interval '1 millisecond',
            attempts = o.attempts + 1
       FROM picked, webhook_endpoints e
      WHERE o.id = picked.id AND e.id = o.endpoint_id
    RETURNING o.id, o.endpoint_id, o.event_type, o.idempotency_key, o.payload, o.attempts, e.url, e.format`,
    [limit, workerId, leaseMs],
  );
  return rows.map((row) => ({
    id: row.id,
    endpointId: row.endpoint_id,
    eventType: row.event_type,
    idempotencyKey: row.idempotency_key,
    payload: row.payload as NotificationEvent,
    attempts: row.attempts,
    url: row.url,
    format: row.format as WebhookFormat,
  }));
}

export async function markDelivered(db: Queryable, id: number): Promise<void> {
  await db.query(
    `UPDATE outbox
        SET status = 'delivered', delivered_at = now(), last_error = NULL, locked_by = NULL, locked_until = NULL
      WHERE id = $1`,
    [id],
  );
}

/** `retryInMs = null` means give up: the row becomes `dead` and stays for inspection. */
export async function markFailed(db: Queryable, id: number, error: string, retryInMs: number | null): Promise<void> {
  if (retryInMs === null) {
    await db.query(
      `UPDATE outbox SET status = 'dead', last_error = $2, locked_by = NULL, locked_until = NULL WHERE id = $1`,
      [id, error],
    );
    return;
  }
  await db.query(
    `UPDATE outbox
        SET last_error = $2,
            next_attempt_at = now() + $3 * interval '1 millisecond',
            locked_by = NULL,
            locked_until = NULL
      WHERE id = $1`,
    [id, error, retryInMs],
  );
}

export type OutboxStats = { pending: number; dead: number; oldestPendingSeconds: number };

export async function outboxStats(db: Queryable): Promise<OutboxStats> {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'dead')::int AS dead,
            COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status = 'pending'))), 0)::float8 AS oldest
       FROM outbox`,
  );
  return { pending: rows[0].pending, dead: rows[0].dead, oldestPendingSeconds: rows[0].oldest };
}

export async function listOutbox(db: Queryable, limit = 50) {
  const { rows } = await db.query(
    `SELECT o.id, o.event_type, o.status, o.attempts, o.next_attempt_at, o.last_error, o.created_at, o.delivered_at,
            e.name AS endpoint_name
       FROM outbox o JOIN webhook_endpoints e ON e.id = o.endpoint_id
      ORDER BY o.id DESC LIMIT $1`,
    [limit],
  );
  return rows;
}
