# Load test with k6: 1,000 monitors, several workers

**Labels:** performance, testing
**Difficulty:** Medium (1 to 2 days)

## Context

ADR 0001 claims a Postgres queue is enough at this scale. This issue turns the claim into numbers.

## Acceptance criteria

- [ ] `scripts/loadtest/echo.mjs`: a tiny local HTTP server that answers fast, so the test measures Faro and not the internet.
- [ ] `scripts/loadtest/seed.mjs`: inserts 1,000 HTTP monitors pointing at the echo server with a 10-second interval (use one multi-row SQL statement, not 1,000 API calls).
- [ ] A k6 script that hits `/api/status` with 200 virtual users while 500 clients hold `/api/events` open.
- [ ] Run with 1, 2 and 4 worker processes and record, for each: `faro_queue_lag_seconds` (p95 and max), checks per second, p95 of `/api/status`, and Postgres CPU. Commit the table to `docs/perf.md` together with a description of the machine.
- [ ] Find the first bottleneck and fix it. A likely candidate is `getStatusPage` running three queries on every request: cache the result for one or two seconds, or build it once per interval and show before and after.
- [ ] Update ADR 0001 with the measured ceiling.

## Files to touch

`scripts/loadtest/*`, `docs/perf.md`, `docs/adr/0001-postgres-job-queue.md`, possibly `apps/api/src/routes/public.ts`.

## Hints

Run the worker with `WORKER_CONCURRENCY` high enough that the echo server, not the worker, is the limit. Watch `pg_stat_activity` while it runs.
