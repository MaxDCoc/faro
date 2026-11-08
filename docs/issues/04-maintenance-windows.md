# Maintenance windows

**Labels:** enhancement, status page
**Difficulty:** Medium (1 to 2 days)

## Context

Planned work should not open incidents, page anyone or hurt the uptime numbers. Teams need to say "this
monitor (or everything) is under maintenance from A to B".

## Acceptance criteria

- [ ] Table `maintenance_windows (id, monitor_id NULL meaning all, starts_at, ends_at, reason, created_at)` and admin endpoints to create, list and delete them.
- [ ] While a window is active the checks still run and are stored, but they do **not** feed the incident state machine and are excluded from the uptime rollups (decide how, for example `counted = false` plus a `maintenance` flag, and document it).
- [ ] The status page shows a "Maintenance" state with the reason and the end time, and the headline ignores monitors under maintenance.
- [ ] Tests: no incident opens during a window; one opens normally after it; the 90-day uptime of a day with a window is not penalised.
- [ ] A window that ends while an incident is open does not silently resolve it.

## Files to touch

- `packages/db/migrations/0002_maintenance.sql`, `packages/db/src/queue.ts` (`recordAttempt`), `packages/db/src/maintenance.ts`, `packages/db/src/status.ts`
- `packages/core/src/status.ts` (a new `DisplayStatus`), `packages/core/src/schemas.ts`
- `apps/api/src/routes/admin.ts`, `apps/web/src/components/StatusPill.tsx`, `apps/web/src/pages/Admin.tsx`

## Hints

The state machine is pure and stays untouched: the decision "is there a window right now?" belongs in
`recordAttempt`, which already runs inside the transaction.
