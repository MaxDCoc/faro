# Rate limiting without Redis

**Labels:** security, api
**Difficulty:** Medium (1 to 2 days)

## Context

The public endpoints (`/api/status`, `/api/events`) and the admin API have no limits. A status page can be
hammered, and an SSE endpoint can be abused to hold thousands of connections open.

## Acceptance criteria

- [ ] Limit `/api/status` and `/api/events` per client IP, and `/api/admin/*` per API key. Limits come from environment variables.
- [ ] **No in-memory counters**: they reset on deploy and are wrong as soon as there are two API replicas. Keep the counters in Postgres with one atomic statement (`INSERT ... ON CONFLICT DO UPDATE ... RETURNING count`) on a `rate_limits (key, window_start, count)` table.
- [ ] Over the limit: `429` with `Retry-After` and `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` headers, in the same error format as the rest of the API.
- [ ] Cap concurrent SSE connections per IP.
- [ ] The worker's maintenance loop deletes expired windows.
- [ ] Test: the limit holds across **two** app instances that share one database. Test: `trustProxy` is honoured, so the real client IP behind nginx is used.
- [ ] Document the trade-off against a Redis or gateway limiter in an ADR.

## Files to touch

- `packages/db/migrations/0002_rate_limits.sql`, `packages/db/src/ratelimit.ts`, `packages/db/src/maintenance.ts`
- `apps/api/src/app.ts` (a `preHandler` hook), `apps/api/src/sse.ts`, `apps/api/src/config.ts`
- `apps/api/test/ratelimit.test.ts`

## Hints

Fixed windows are enough for a first version. Think about what an attacker gains from the boundary of two windows.
