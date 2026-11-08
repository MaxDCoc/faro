# ADR 0001: The check queue lives in Postgres (FOR UPDATE SKIP LOCKED), not in Redis

Status: accepted. Date: 2026-11-08.

## Context

Faro has to run thousands of small checks on a schedule, from more than one worker process, and it must be
safe to start extra workers at any time. Two properties matter more than raw throughput:

1. A check must not be executed twice at the same time by two workers.
2. A check must not be lost when a worker dies halfway, and its result must not be recorded twice.

The usual answer is "put a queue in front of the workers": Redis with BullMQ, RabbitMQ, SQS. Each one is
another service to run, secure, monitor and keep in sync with the database.

## Decision

The queue is a table, `check_jobs`, in the same Postgres that stores everything else.

```sql
-- claim: each worker takes different rows, never waits for another worker's rows
SELECT j.id FROM check_jobs j
 WHERE j.run_at <= now() AND (j.locked_until IS NULL OR j.locked_until < now())
 ORDER BY j.run_at LIMIT $1
 FOR UPDATE OF j SKIP LOCKED;
```

- **`SKIP LOCKED`** makes concurrent claimers skip rows another transaction already locked, so N workers
  share the table without blocking each other and without double-claiming.
- **Leases** (`locked_until`, set to the monitor's timeout plus a grace period) replace acknowledgements. A
  worker that dies simply stops renewing; when the lease expires another worker claims the job. That is
  at-least-once execution.
- **Fencing**: recording a result starts with `SELECT ... WHERE id = $1 AND locked_by = $2 FOR UPDATE`.
  A worker whose lease was taken over finds no row and its late result is discarded.
- **Idempotent scheduling**: the scheduler enqueues with `UNIQUE (monitor_id, scheduled_for)` and only when
  the monitor has no job in flight, so a slow worker pool cannot make the queue grow without bound and
  running two schedulers does no harm.
- **One transaction per result**: inserting the result, running the incident state machine, opening or
  resolving the incident, writing the outbox rows, deleting the job and sending `pg_notify` all commit
  together or not at all. That turns at-least-once execution into effectively-once recording.
- **Time comes from the database** (`now()`), not from the workers, so clock skew between machines cannot
  reorder the queue.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Redis + BullMQ | A second stateful service, and no transaction that spans "job done" and "result stored". We would need our own idempotency layer to get what one `COMMIT` gives us here. |
| RabbitMQ / SQS | Same, plus more operational weight than a project this size deserves. |
| In-process timers | Cannot scale past one process, and a restart loses every pending check. |
| Postgres `LISTEN/NOTIFY` as the queue | Notifications are not durable. We use it only to *wake up* readers (ADR 0003), never to carry work. |

## Consequences

- Fewer moving parts: `docker compose up` needs one stateful service.
- The queue is inspectable with plain SQL (`SELECT * FROM check_jobs`) and exposes its health as a number:
  `faro_queue_lag_seconds`, the age of the oldest due job that nobody has claimed.
- Workers poll (every 500 ms by default) instead of being pushed to. For a monitoring product that is fine.
- A busy queue creates dead rows; autovacuum handles it at this scale. The honest ceiling is in the low
  thousands of jobs per second. If that is ever the bottleneck, the next steps are partitioning, a
  `LISTEN/NOTIFY` wake-up for idle workers, or moving the queue to a dedicated broker, in that order.

## Where to read the code

`packages/db/src/queue.ts` (`enqueueDue`, `claimJobs`, `recordAttempt`), the tests in
`packages/db/test/queue.test.ts` (including eight workers claiming 40 jobs with no duplicates) and
`apps/worker/test/pipeline.test.ts` (lease takeover, concurrency limit).
