import {
  applyObservation,
  displayStatus,
  jitterIntervalMs,
  type DisplayStatus,
  type HealthState,
  type IncidentEvent,
  type LiveEvent,
  type MonitorKind,
  type NotificationEvent,
  type Rng,
} from '@faro/core';
import { CHANNEL } from './events';
import { enqueueNotification } from './outbox';
import { withTransaction, type Pool, type Queryable } from './pool';
import type { CheckOutcome } from './types';

/*
 * The job queue. See docs/adr/0001-postgres-job-queue.md for why this lives in Postgres.
 *
 * Life of a check:
 *   1. enqueueDue()   - the scheduler turns "this monitor is due" into a row in check_jobs.
 *   2. claimJobs()    - a worker takes rows with FOR UPDATE SKIP LOCKED and a lease (locked_until).
 *   3. recordAttempt()- the worker stores the result. A failure with attempts left reschedules the same
 *                       job (the retry); otherwise the result feeds the incident state machine and
 *                       the job is deleted, all in ONE transaction.
 * If a worker dies, its lease expires and another worker claims the job again (at-least-once).
 */

export type EnqueueOptions = {
  /** Maximum monitors scheduled per call. */
  batchSize?: number;
  /** Interval spread, 0.1 = +/-10%, so monitors do not fire in lockstep. */
  jitterRatio?: number;
  rng?: Rng;
};

/** Enqueues one job for every enabled monitor that is due and has no job in flight. Returns how many. */
export async function enqueueDue(pool: Pool, opts: EnqueueOptions = {}): Promise<number> {
  const batchSize = opts.batchSize ?? 200;
  const jitterRatio = opts.jitterRatio ?? 0.1;
  const rng = opts.rng ?? Math.random;

  return withTransaction(pool, async (tx) => {
    // Paused monitors must not leave stale jobs behind (unless a worker still holds one).
    await tx.query(
      `DELETE FROM check_jobs j USING monitors m
        WHERE m.id = j.monitor_id AND NOT m.enabled
          AND (j.locked_until IS NULL OR j.locked_until < now())`,
    );

    // SKIP LOCKED lets several schedulers run at once without scheduling the same monitor twice.
    // NOT EXISTS keeps at most one job per monitor in flight, so a slow worker pool cannot make
    // the queue grow without bound.
    const { rows } = await tx.query<{ id: string; interval_seconds: number; next_run_at: Date; db_now: Date }>(
      `SELECT m.id, m.interval_seconds, m.next_run_at, now() AS db_now
         FROM monitors m
        WHERE m.enabled
          AND m.next_run_at <= now()
          AND NOT EXISTS (SELECT 1 FROM check_jobs j WHERE j.monitor_id = m.id)
        ORDER BY m.next_run_at
        LIMIT $1
        FOR UPDATE OF m SKIP LOCKED`,
      [batchSize],
    );

    for (const monitor of rows) {
      // Next run counts from *now*, not from the missed slot: after an outage we run once, not 500 times.
      const nextRunAt = new Date(
        monitor.db_now.getTime() + jitterIntervalMs(monitor.interval_seconds * 1000, jitterRatio, rng),
      );
      await tx.query('UPDATE monitors SET next_run_at = $2 WHERE id = $1', [monitor.id, nextRunAt]);
      await tx.query(
        `INSERT INTO check_jobs (monitor_id, scheduled_for, run_at)
         VALUES ($1, $2, now())
         ON CONFLICT (monitor_id, scheduled_for) DO NOTHING`,
        [monitor.id, monitor.next_run_at],
      );
    }
    return rows.length;
  });
}

export type ClaimedJob = {
  id: number;
  monitorId: string;
  attempt: number;
  scheduledFor: Date;
  monitor: {
    id: string;
    name: string;
    kind: MonitorKind;
    config: Record<string, unknown>;
    timeoutMs: number;
    failureThreshold: number;
    recoveryThreshold: number;
  };
};

/**
 * Claims up to `limit` due jobs. The lease lasts the monitor's timeout plus a grace period: if the
 * worker is still alive it will have reported by then, and if not, someone else may take the job.
 */
export async function claimJobs(pool: Pool, workerId: string, limit: number, leaseGraceMs = 15_000): Promise<ClaimedJob[]> {
  if (limit <= 0) return [];
  const { rows } = await pool.query(
    `WITH picked AS (
       SELECT j.id
         FROM check_jobs j
         JOIN monitors m ON m.id = j.monitor_id
        WHERE j.run_at <= now()
          AND (j.locked_until IS NULL OR j.locked_until < now())
          AND m.enabled
        ORDER BY j.run_at
        LIMIT $1
        FOR UPDATE OF j SKIP LOCKED
     )
     UPDATE check_jobs j
        SET locked_by = $2,
            locked_until = now() + (m.timeout_ms + $3) * interval '1 millisecond'
       FROM picked, monitors m
      WHERE j.id = picked.id AND m.id = j.monitor_id
    RETURNING j.id, j.monitor_id, j.attempt, j.scheduled_for,
              m.name, m.kind, m.config, m.timeout_ms, m.failure_threshold, m.recovery_threshold`,
    [limit, workerId, leaseGraceMs],
  );
  return rows.map((row) => ({
    id: row.id,
    monitorId: row.monitor_id,
    attempt: row.attempt,
    scheduledFor: row.scheduled_for,
    monitor: {
      id: row.monitor_id,
      name: row.name,
      kind: row.kind,
      config: row.config,
      timeoutMs: row.timeout_ms,
      failureThreshold: row.failure_threshold,
      recoveryThreshold: row.recovery_threshold,
    },
  }));
}

export type RecordOptions = {
  /** Attempts per job. 2 means "retry once before counting a failure". */
  maxAttempts: number;
  retryDelayMs: number;
  /** When the check started; becomes the observation time for the state machine. */
  startedAt: Date;
};

export type RecordResult =
  | { kind: 'retry' }
  | { kind: 'lost' }
  | { kind: 'recorded'; ignored: boolean; status: DisplayStatus; events: IncidentEvent[] };

/**
 * Stores one attempt. Everything below happens in a single transaction, which is what turns
 * at-least-once execution into effectively-once recording.
 */
export async function recordAttempt(
  pool: Pool,
  job: ClaimedJob,
  workerId: string,
  outcome: CheckOutcome,
  opts: RecordOptions,
): Promise<RecordResult> {
  return withTransaction(pool, async (tx): Promise<RecordResult> => {
    // Fencing: only the worker that still holds the lease may record. If our lease expired and the
    // job was claimed again, our (late) result is discarded instead of being counted twice.
    const owned = await tx.query('SELECT id FROM check_jobs WHERE id = $1 AND locked_by = $2 FOR UPDATE', [
      job.id,
      workerId,
    ]);
    if (owned.rows.length === 0) return { kind: 'lost' };

    const willRetry = !outcome.ok && job.attempt < opts.maxAttempts;
    await tx.query(
      `INSERT INTO check_results (monitor_id, job_id, attempt, checked_at, ok, latency_ms, status_code, error, counted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (job_id, attempt) DO NOTHING`,
      [
        job.monitorId,
        job.id,
        job.attempt,
        opts.startedAt,
        outcome.ok,
        outcome.latencyMs,
        outcome.statusCode ?? null,
        outcome.error ?? null,
        !willRetry,
      ],
    );

    if (willRetry) {
      await tx.query(
        `UPDATE check_jobs
            SET attempt = attempt + 1,
                run_at = now() + $2 * interval '1 millisecond',
                locked_by = NULL,
                locked_until = NULL
          WHERE id = $1`,
        [job.id, opts.retryDelayMs],
      );
      return { kind: 'retry' };
    }

    // Serialise state changes per monitor, then run the pure state machine on the stored state.
    const locked = await tx.query('SELECT * FROM monitors WHERE id = $1 FOR UPDATE', [job.monitorId]);
    const monitor = locked.rows[0];
    if (!monitor) return { kind: 'lost' };

    const previous: HealthState = {
      status: monitor.status,
      failStreak: monitor.fail_streak,
      successStreak: monitor.success_streak,
      streakStartedAt: monitor.streak_started_at,
      statusSince: monitor.status_since,
      lastObservedAt: monitor.last_observed_at,
    };
    const step = applyObservation(
      previous,
      { ok: outcome.ok, at: opts.startedAt, error: outcome.error },
      { failureThreshold: monitor.failure_threshold, recoveryThreshold: monitor.recovery_threshold },
    );

    if (!step.ignored) {
      const next = step.state;
      await tx.query(
        `UPDATE monitors
            SET status = $2, fail_streak = $3, success_streak = $4, streak_started_at = $5,
                status_since = $6, last_observed_at = $7, last_latency_ms = $8, last_error = $9,
                updated_at = now()
          WHERE id = $1`,
        [
          job.monitorId,
          next.status,
          next.failStreak,
          next.successStreak,
          next.streakStartedAt,
          next.statusSince,
          next.lastObservedAt,
          outcome.latencyMs,
          outcome.ok ? null : (outcome.error ?? 'check failed'),
        ],
      );
    }

    const live: LiveEvent[] = [];
    for (const event of step.events) {
      if (event.type === 'incident.opened') {
        const inserted = await tx.query<{ id: number }>(
          `INSERT INTO incidents (monitor_id, opened_at, cause) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING RETURNING id`,
          [job.monitorId, event.openedAt, event.cause],
        );
        const incidentId = inserted.rows[0]?.id;
        if (incidentId === undefined) continue; // the database already has an open incident for this monitor
        await enqueueNotification(tx, {
          id: `incident:${incidentId}:opened`,
          type: 'incident.opened',
          at: event.detectedAt.toISOString(),
          monitor: { id: job.monitorId, name: monitor.name },
          incident: {
            id: incidentId,
            openedAt: event.openedAt.toISOString(),
            resolvedAt: null,
            cause: event.cause,
          },
        } satisfies NotificationEvent);
        live.push({
          type: 'incident',
          action: 'opened',
          monitorId: job.monitorId,
          incidentId,
          at: event.detectedAt.toISOString(),
        });
      } else {
        const resolved = await tx.query<{ id: number; opened_at: Date; cause: string | null }>(
          `UPDATE incidents SET resolved_at = $2
            WHERE monitor_id = $1 AND resolved_at IS NULL
          RETURNING id, opened_at, cause`,
          [job.monitorId, event.resolvedAt],
        );
        const incident = resolved.rows[0];
        if (!incident) continue;
        await enqueueNotification(tx, {
          id: `incident:${incident.id}:resolved`,
          type: 'incident.resolved',
          at: event.confirmedAt.toISOString(),
          monitor: { id: job.monitorId, name: monitor.name },
          incident: {
            id: incident.id,
            openedAt: incident.opened_at.toISOString(),
            resolvedAt: event.resolvedAt.toISOString(),
            cause: incident.cause,
          },
        } satisfies NotificationEvent);
        live.push({
          type: 'incident',
          action: 'resolved',
          monitorId: job.monitorId,
          incidentId: incident.id,
          at: event.confirmedAt.toISOString(),
        });
      }
    }

    await tx.query('DELETE FROM check_jobs WHERE id = $1', [job.id]);

    const status = displayStatus(step.state);
    if (!step.ignored) {
      live.unshift({
        type: 'check',
        monitorId: job.monitorId,
        ok: outcome.ok,
        latencyMs: outcome.latencyMs,
        at: opts.startedAt.toISOString(),
        status,
        since: step.state.statusSince?.toISOString() ?? null,
      });
    }
    // NOTIFY is transactional: listeners hear about these only if this transaction commits.
    for (const event of live) {
      await tx.query('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify(event)]);
    }

    return { kind: 'recorded', ignored: step.ignored, status, events: step.events };
  });
}

export type QueueStats = {
  /** Jobs that are due and waiting for a worker. */
  depth: number;
  /** Jobs currently leased by a worker. */
  running: number;
  /** Age in seconds of the oldest due-and-unclaimed job: the number that says "workers are falling behind". */
  lagSeconds: number;
};

export async function queueStats(db: Queryable): Promise<QueueStats> {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE run_at <= now() AND (locked_until IS NULL OR locked_until < now()))::int AS depth,
            count(*) FILTER (WHERE locked_until >= now())::int AS running,
            COALESCE(EXTRACT(EPOCH FROM (now() - min(run_at)
              FILTER (WHERE run_at <= now() AND (locked_until IS NULL OR locked_until < now())))), 0)::float8 AS lag
       FROM check_jobs`,
  );
  return { depth: rows[0].depth, running: rows[0].running, lagSeconds: rows[0].lag };
}
