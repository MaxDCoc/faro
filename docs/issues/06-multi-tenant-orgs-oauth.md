# Multi-tenant organisations with OAuth login

**Labels:** enhancement, architecture, security
**Difficulty:** Hard (a week)

## Context

Faro is single-tenant: one status page, one set of API keys. To host it for several teams, monitors need an
owner, people need to sign in, and one team must never see or change another team's data.

## Acceptance criteria

- [ ] Tables `users`, `orgs`, `memberships (user, org, role)` with roles `owner`, `editor`, `viewer`. Monitors, webhooks and API keys belong to an org.
- [ ] Public status pages per org at `/s/:slug`; the current page becomes the default org's.
- [ ] Sign in with GitHub OAuth (authorization code flow with a `state` parameter, or PKCE), a signed `HttpOnly`, `SameSite=Lax` session cookie, and CSRF protection on unsafe methods.
- [ ] **Every query is scoped by org.** Tests prove a user of org A cannot read, update or delete anything of org B, including by guessing UUIDs, and that a `viewer` cannot write.
- [ ] A migration moves existing single-tenant data into a default org without downtime.
- [ ] API keys carry an org and only work for it.
- [ ] Write an ADR on how the scoping is enforced (an `org_id` argument everywhere, or Postgres row-level security) and why.

## Files to touch

Nearly everything: `packages/db/migrations/0002_orgs.sql`, every function in `packages/db/src/monitors.ts`, `admin.ts`,
`status.ts`, `queue.ts` (workers stay global), `apps/api/src/auth.ts` and `routes/*`, `apps/web` (login, org switcher).

## Hints

Do it in slices that each keep the tests green: first add `org_id` with a default org, then scope reads, then
writes, then add login. Row-level security is worth an experiment, but it is easy to get wrong with a connection pool.
