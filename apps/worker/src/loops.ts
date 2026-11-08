import { backoffDelayMs, buildNotification, classifyDelivery, jitterIntervalMs, type DeliveryVerdict } from '@faro/core';
import {
  claimJobs,
  claimOutbox,
  enqueueDue,
  markDelivered,
  markFailed,
  prune,
  recordAttempt,
  rollupRecent,
  type CheckOutcome,
  type ClaimedJob,
  type OutboxRow,
  type Pool,
} from '@faro/db';
import { runCheck } from './checks';
import { describeError } from './checks/http';
import type { WorkerConfig } from './config';
import type { Logger } from './logger';
import type { Metrics } from './metrics';

export type Deps = {
  pool: Pool;
  config: WorkerConfig;
  log: Logger;
  metrics: Metrics;
  /** Injectable for tests. */
  checker?: (monitor: ClaimedJob['monitor']) => Promise<CheckOutcome>;
  fetchImpl?: typeof fetch;
};

/** The scheduler: turns "this monitor is due" into queued jobs. Safe to run in many processes at once. */
export async function schedulerTick(deps: Deps): Promise<number> {
  const queued = await enqueueDue(deps.pool, { jitterRatio: deps.config.jitterRatio });
  if (queued > 0) deps.log.debug({ queued }, 'scheduled checks');
  return queued;
}

/**
 * The runner: claims as many jobs as it has free slots (never more, or leases would be wasted),
 * runs them concurrently and records each result. `idle()` resolves when everything in flight is done.
 */
export class CheckRunner {
  private readonly inflight = new Set<Promise<void>>();

  constructor(private readonly deps: Deps) {}

  async tick(): Promise<number> {
    const free = this.deps.config.concurrency - this.inflight.size;
    if (free <= 0) return 0;
    const jobs = await claimJobs(this.deps.pool, this.deps.config.workerId, free);
    for (const job of jobs) {
      const promise: Promise<void> = this.execute(job).finally(() => this.inflight.delete(promise));
      this.inflight.add(promise);
    }
    return jobs.length;
  }

  async idle(): Promise<void> {
    await Promise.allSettled([...this.inflight]);
  }

  private async execute(job: ClaimedJob): Promise<void> {
    const { pool, config, log, metrics } = this.deps;
    const startedAt = new Date();

    metrics.inflight.inc();
    let outcome: CheckOutcome;
    try {
      outcome = await (this.deps.checker ?? runCheck)(job.monitor);
    } catch (error) {
      outcome = { ok: false, latencyMs: null, error: describeError(error, job.monitor.timeoutMs) };
    } finally {
      metrics.inflight.dec();
    }
    const label = outcome.ok ? 'ok' : 'fail';
    metrics.checkDuration.observe({ kind: job.monitor.kind, outcome: label }, (outcome.latencyMs ?? 0) / 1000);

    try {
      const result = await recordAttempt(pool, job, config.workerId, outcome, {
        maxAttempts: config.checkMaxAttempts,
        // jitter the retry too, so a hundred failing monitors do not retry in the same instant
        retryDelayMs: jitterIntervalMs(config.checkRetryDelayMs, 0.25),
        startedAt,
      });
      metrics.checksTotal.inc({ kind: job.monitor.kind, outcome: label, result: result.kind });
      log[outcome.ok ? 'debug' : 'info'](
        {
          monitor: job.monitor.name,
          attempt: job.attempt,
          ok: outcome.ok,
          latencyMs: outcome.latencyMs,
          error: outcome.error,
          result: result.kind,
        },
        'check finished',
      );
      if (result.kind === 'recorded') {
        for (const event of result.events) log.warn({ monitor: job.monitor.name, event: event.type }, 'incident state changed');
      }
    } catch (error) {
      // The lease will expire and the job will be claimed again: at-least-once, not never.
      log.error({ err: error, monitor: job.monitor.name }, 'could not record a check result');
    }
  }
}

export type DeliveryResult = { verdict: DeliveryVerdict; status: number | null; error: string | null };

/** POSTs one notification. The Idempotency-Key header lets the receiver ignore a repeated delivery. */
export async function deliverWebhook(
  row: OutboxRow,
  opts: { timeoutMs: number; fetchImpl?: typeof fetch },
): Promise<DeliveryResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(row.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Faro-Webhook/0.1',
        'idempotency-key': row.idempotencyKey,
        'x-faro-event': row.eventType,
        'x-faro-attempt': String(row.attempts),
      },
      body: JSON.stringify(buildNotification(row.payload, row.format)),
      signal: AbortSignal.timeout(opts.timeoutMs),
      redirect: 'manual', // a webhook URL that redirects is treated as an error, not followed blindly
    });
    await response.body?.cancel().catch(() => {});
    return {
      verdict: classifyDelivery(response.status),
      status: response.status,
      error: response.status >= 200 && response.status < 300 ? null : `HTTP ${response.status}`,
    };
  } catch (error) {
    return { verdict: classifyDelivery(null), status: null, error: describeError(error, opts.timeoutMs) };
  }
}

/** Delivers due outbox rows at-least-once, with exponential backoff and a cap on attempts. */
export class OutboxRunner {
  constructor(private readonly deps: Deps) {}

  async tick(): Promise<number> {
    const { pool, config } = this.deps;
    const rows = await claimOutbox(pool, config.workerId, config.outboxBatch);
    await Promise.all(rows.map((row) => this.deliver(row)));
    return rows.length;
  }

  private async deliver(row: OutboxRow): Promise<void> {
    const { pool, config, log, metrics } = this.deps;
    const result = await deliverWebhook(row, { timeoutMs: config.webhookTimeoutMs, fetchImpl: this.deps.fetchImpl });
    const context = { outboxId: row.id, event: row.eventType, key: row.idempotencyKey, attempt: row.attempts, status: result.status };

    try {
      if (result.verdict === 'ok') {
        await markDelivered(pool, row.id);
        metrics.deliveries.inc({ result: 'ok' });
        log.info(context, 'webhook delivered');
        return;
      }
      const error = result.error ?? 'delivery failed';
      if (result.verdict === 'dead' || row.attempts >= config.outboxMaxAttempts) {
        await markFailed(pool, row.id, error, null);
        metrics.deliveries.inc({ result: 'dead' });
        log.error({ ...context, error }, 'webhook gave up');
        return;
      }
      const delay = backoffDelayMs(row.attempts, { baseMs: config.outboxBackoffBaseMs, maxMs: config.outboxBackoffMaxMs });
      await markFailed(pool, row.id, error, delay);
      metrics.deliveries.inc({ result: 'retry' });
      log.warn({ ...context, error, retryInMs: delay }, 'webhook failed, will retry');
    } catch (error) {
      log.error({ err: error, ...context }, 'could not update the outbox; the lease will expire and it will be retried');
    }
  }
}

/** Rollups every tick; pruning at most once an hour. */
export function createMaintenance(deps: Deps) {
  let lastPrune = 0;
  return async function maintenanceTick(): Promise<void> {
    await rollupRecent(deps.pool);
    if (Date.now() - lastPrune > 3_600_000) {
      lastPrune = Date.now();
      const pruned = await prune(deps.pool, { resultDays: deps.config.retentionDays, outboxDays: 14 });
      if (pruned.results + pruned.outbox > 0) deps.log.info(pruned, 'pruned old rows');
    }
  };
}

/** Runs `fn` repeatedly, waiting `ms` after each run finishes, so slow ticks never overlap. */
export function every(ms: number, fn: () => Promise<unknown>, log: Logger, name: string): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const run = async () => {
    if (stopped) return;
    try {
      await fn();
    } catch (error) {
      log.error({ err: error, loop: name }, 'loop tick failed');
    }
    if (!stopped) timer = setTimeout(run, ms);
  };
  timer = setTimeout(run, 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function startWorker(deps: Deps) {
  const { config, log } = deps;
  const runner = new CheckRunner(deps);
  const outbox = new OutboxRunner(deps);
  const maintenance = createMaintenance(deps);

  const stops = [
    every(config.schedulerTickMs, () => schedulerTick(deps), log, 'scheduler'),
    every(config.pollMs, () => runner.tick(), log, 'runner'),
    every(1000, () => outbox.tick(), log, 'outbox'),
    every(30_000, maintenance, log, 'maintenance'),
  ];

  return {
    runner,
    /** Stops taking new work, then waits (up to graceMs) for the checks already running. */
    async stop(graceMs = 20_000): Promise<void> {
      for (const stop of stops) stop();
      await Promise.race([runner.idle(), new Promise((resolve) => setTimeout(resolve, graceMs))]);
    },
  };
}
