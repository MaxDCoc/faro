import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { z } from 'zod';

const number = (fallback: number, min = 0) => z.coerce.number().min(min).default(fallback);

const schema = z.object({
  DATABASE_URL: z.string().default('postgres://faro:faro@localhost:5433/faro'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  WORKER_ID: z.string().optional(),
  /** Checks running at the same time in this process. */
  WORKER_CONCURRENCY: number(10, 1),
  /** How often the runner looks for claimable jobs. */
  WORKER_POLL_MS: number(500, 25),
  /** How often the scheduler looks for monitors that are due. */
  SCHEDULER_TICK_MS: number(1000, 50),
  /** Attempts per check. 2 = retry once before the failure counts. */
  CHECK_MAX_ATTEMPTS: number(2, 1),
  CHECK_RETRY_DELAY_MS: number(2000, 10),
  /** Spread applied to every interval so monitors do not fire in lockstep. */
  JITTER_RATIO: number(0.1, 0),
  OUTBOX_BATCH: number(10, 1),
  OUTBOX_MAX_ATTEMPTS: number(8, 1),
  OUTBOX_BACKOFF_BASE_MS: number(5000, 10),
  OUTBOX_BACKOFF_MAX_MS: number(900_000, 100),
  WEBHOOK_TIMEOUT_MS: number(5000, 100),
  /** Raw check results are kept this many days; daily rollups are kept forever. */
  RETENTION_DAYS: number(30, 1),
  WORKER_METRICS_PORT: number(9100, 0),
});

export type WorkerConfig = {
  databaseUrl: string;
  logLevel: string;
  workerId: string;
  concurrency: number;
  pollMs: number;
  schedulerTickMs: number;
  checkMaxAttempts: number;
  checkRetryDelayMs: number;
  jitterRatio: number;
  outboxBatch: number;
  outboxMaxAttempts: number;
  outboxBackoffBaseMs: number;
  outboxBackoffMaxMs: number;
  webhookTimeoutMs: number;
  retentionDays: number;
  metricsPort: number;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const parsed = schema.parse(env);
  return {
    databaseUrl: parsed.DATABASE_URL,
    logLevel: parsed.LOG_LEVEL,
    // Unique per process, so the lease owner in the database tells you which worker holds a job.
    workerId: parsed.WORKER_ID ?? `${hostname()}-${process.pid}-${randomBytes(2).toString('hex')}`,
    concurrency: parsed.WORKER_CONCURRENCY,
    pollMs: parsed.WORKER_POLL_MS,
    schedulerTickMs: parsed.SCHEDULER_TICK_MS,
    checkMaxAttempts: parsed.CHECK_MAX_ATTEMPTS,
    checkRetryDelayMs: parsed.CHECK_RETRY_DELAY_MS,
    jitterRatio: parsed.JITTER_RATIO,
    outboxBatch: parsed.OUTBOX_BATCH,
    outboxMaxAttempts: parsed.OUTBOX_MAX_ATTEMPTS,
    outboxBackoffBaseMs: parsed.OUTBOX_BACKOFF_BASE_MS,
    outboxBackoffMaxMs: parsed.OUTBOX_BACKOFF_MAX_MS,
    webhookTimeoutMs: parsed.WEBHOOK_TIMEOUT_MS,
    retentionDays: parsed.RETENTION_DAYS,
    metricsPort: parsed.WORKER_METRICS_PORT,
  };
}
