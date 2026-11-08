# Run checks from several regions and open incidents by quorum

**Labels:** enhancement, architecture
**Difficulty:** Hard (several days)

## Context

Every check runs from wherever the worker lives. A network problem next to the worker looks like an outage of
the target. Serious monitors check from several regions and only declare an incident when enough of them agree.

## Acceptance criteria

- [ ] `WORKER_REGION` (for example `sa-east`, `eu-west`). A worker only claims jobs of its own region.
- [ ] A monitor has a list of regions (default: every region that has a worker). The scheduler enqueues one job per monitor and region each interval, still idempotently.
- [ ] A pure function in `@faro/core` (`quorum.ts`) turns the latest result of each region into one verdict: failing only when at least K of N regions fail (default: a majority). Unit tested, including ties, one missing region and a single region.
- [ ] The incident state machine still receives **one observation per interval**: the quorum verdict, not one per region.
- [ ] `check_results` stores the region, and the status page shows per-region latency.
- [ ] Integration test: three regions, one cannot reach the target, no incident opens; two fail, one opens.
- [ ] A setup with a single worker and no regions keeps working unchanged.

## Files to touch

- `packages/db/migrations/0002_regions.sql` (region columns, `UNIQUE (monitor_id, region, scheduled_for)`)
- `packages/db/src/queue.ts` (`enqueueDue`, `claimJobs`, `recordAttempt`)
- `packages/core/src/quorum.ts` and `packages/core/test/quorum.test.ts`
- `packages/core/src/schemas.ts`, `apps/worker/src/config.ts`, `apps/worker/src/loops.ts`
- `apps/web/src/components/MonitorRow.tsx`

## Hints

Start with the pure function and its tests. Decide first where the quorum is evaluated (in the transaction of
the last region to report is the simplest) and write that decision down in a new ADR.
