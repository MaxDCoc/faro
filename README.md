# Faro

[![CI](https://github.com/MaxDCoc/faro/actions/workflows/ci.yml/badge.svg)](https://github.com/MaxDCoc/faro/actions/workflows/ci.yml)

An open-source **uptime monitor with public status pages**. HTTP(S) and TCP checks run from a separate worker
process, a Postgres-backed job queue keeps several workers safe, an incident state machine decides when
something is really down, and the status page updates live over Server-Sent Events.

<p>
  <img src="docs/screenshots/status-page-dark.jpg" alt="The Faro status page in the dark theme: one service down, three operational, 90-day uptime bars and an open incident" width="49%">
  <img src="docs/screenshots/status-page-light.jpg" alt="The same page in the light theme" width="49%">
</p>

> **Status.** Core, database layer, worker, API and web app are built, type-checked and tested (168 tests against a
> real PostgreSQL; CI runs them on Node 20, 22 and 24). **`docker compose up --build` was verified on 2026-11-08** (see [Docker](#docker)).
> The demo's 90-day history is **synthetic** so the page is not empty on first run; every check after the first start is real.

## What it does

- **Monitors**: HTTP(S) (method, expected status range, timeout, optional keyword) and TCP port checks, each with its own interval.
- **Scheduler and workers**: due checks are claimed with `FOR UPDATE SKIP LOCKED` and a lease, with a concurrency limit, timeouts, interval jitter and one retry before a failure counts. Every attempt is stored (latency, status code, error).
- **Incident state machine** (`packages/core`, pure and unit tested): opens after N consecutive failures, resolves after M successes, ignores duplicate and out-of-order results, and does not flap.
- **Notifications**: Slack, Discord and generic webhooks through a transactional outbox, with exponential backoff, `Idempotency-Key` headers and at-least-once delivery.
- **Public status page**: current state per service, 90-day uptime bars from daily rollups, latency sparkline, incident history, live updates, light and dark themes, keyboard access, screen-reader labels, WCAG AA colour contrast (checked by a script in CI), a phone layout.
- **Admin**: hashed API keys protect every write endpoint; a small admin UI at `/admin`; OpenAPI docs at `/docs`.
- **Observability**: pino JSON logs, Prometheus `/metrics` (check-duration histogram, queue lag), `/healthz`.

## Quick start (no Docker needed)

Requires Node 20.19 or newer.

```bash
npm install
npm run db:embedded        # a real PostgreSQL from npm on localhost:5433 (leave it running)
npm test                   # 168 tests, they use that Postgres
```

Run everything with demo data (four monitors, one failing on purpose):

```bash
FARO_SEED_DEMO=true FARO_DEMO_ENDPOINTS=true FARO_BOOTSTRAP_API_KEY=faro_demo_key_change_me npm run dev
```

| What | Where |
| --- | --- |
| Status page | http://localhost:5180 |
| Admin (key `faro_demo_key_change_me`) | http://localhost:5180/admin |
| API and OpenAPI docs | http://localhost:8787/docs |
| API metrics, worker metrics | http://localhost:8787/metrics, http://localhost:9100/metrics |

After about 35 seconds the failing monitor opens an incident (three failed checks, each retried once) and the
page turns red. Create a real key with `npm run create-key -- "my laptop"`. All settings are in [`.env.example`](.env.example).

With Docker installed you can use `npm run db:up` instead of `npm run db:embedded`.

### Docker

```bash
docker compose up -d --build   # postgres :5433, api :8787, worker metrics :9100, web :5180
docker compose down            # stop, keep the data volume
docker compose down -v         # stop and delete the data
```

**Verified on 2026-11-08** (Docker 28.5.1 on Windows 11, WSL2 backend). The first build worked without changes:

- The three images build from one `Dockerfile` (api 247 MB, worker 247 MB, web 74 MB) and all four services start; postgres and api report healthy.
- API: `/healthz` returns `ok` with the database up, `/metrics` exposes `faro_queue_lag_seconds`, `faro_sse_clients` and the request histogram. The worker serves `/healthz` and `/metrics` (`faro_check_duration_seconds`, `faro_checks_total`).
- Status page at http://localhost:5180 through nginx: the four seeded monitors with 90 days of history; `/admin` and `/docs` work too, and the SSE stream (`/api/events`) delivers `check` events live through the proxy. The browser console is clean.
- The failing demo monitor opened an incident within about 45 seconds with the cause `HTTP 503 (expected 200-299)`, and the headline turned to "Part of the system is down".
- Restarting the API does not seed twice (`demo data already present`), and no error-level log line appeared in any container.

Afterwards the published ports were restricted to `127.0.0.1` by default (`FARO_BIND_ADDRESS`). That change only touches the `ports:` lines and was checked with `docker compose config`, not by running the stack again.

Not covered by that check: other host operating systems, several worker containers (`--scale worker=3`), and production hardening (TLS, secrets, backups). Host ports can be changed with `FARO_API_PORT`, `FARO_WEB_PORT` and friends; `FARO_BIND_ADDRESS=0.0.0.0` exposes the stack on your network, so change the demo API key and the database password first.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Status page and admin"]
  end
  subgraph API["apps/api (Fastify + zod)"]
    STATUS["GET /api/status"]
    EVENTS["GET /api/events (SSE)"]
    ADMIN["/api/admin/* (API key)"]
  end
  subgraph Worker["apps/worker (run as many as you like)"]
    SCHED["Scheduler"]
    RUN["Check runner"]
    OUT["Webhook delivery"]
  end
  PG[("PostgreSQL: queue, results, rollups, incidents, outbox")]
  TARGETS["Monitored HTTP and TCP services"]
  HOOKS["Slack, Discord, webhooks"]

  UI -->|fetch| STATUS
  UI -->|EventSource| EVENTS
  UI -->|Bearer key| ADMIN
  STATUS --> PG
  ADMIN --> PG
  SCHED -->|enqueue due checks| PG
  RUN -->|claim with SKIP LOCKED| PG
  RUN -->|HTTP or TCP| TARGETS
  RUN -->|"result + incident + outbox + NOTIFY in one transaction"| PG
  PG -->|LISTEN / NOTIFY| EVENTS
  OUT -->|claim| PG
  OUT -->|"POST + Idempotency-Key"| HOOKS
```

```
packages/core    pure domain: state machine, uptime math, backoff, notification formatting, zod schemas
packages/db      plain-SQL migrations, job queue, outbox, rollups, queries, API keys, demo seed
apps/api         Fastify, OpenAPI, SSE, metrics
apps/worker      scheduler, check runners, webhook delivery (a separate process)
apps/web         React status page and admin
docs/adr         architecture decision records
docs/issues      the backlog, written as ready-to-paste GitHub issues
```

## Design decisions

- **The queue is a Postgres table, not Redis.** `SKIP LOCKED` for claiming, leases instead of acknowledgements, fencing for late workers, and the result, incident and notification committed in one transaction. [ADR 0001](docs/adr/0001-postgres-job-queue.md)
- **Incidents come from a small pure function with hysteresis.** Easy to test, easy to explain. [ADR 0002](docs/adr/0002-incident-state-machine.md)
- **Live updates: SSE fed by `LISTEN/NOTIFY`.** No second message broker; the page refetches on reconnect because NOTIFY is not durable. [ADR 0003](docs/adr/0003-live-updates-sse-listen-notify.md)
- **Notifications use a transactional outbox**, delivered at least once with idempotency keys. [ADR 0004](docs/adr/0004-transactional-outbox.md)
- **Rollups are recomputed, not incremented**, so they are idempotent; raw results are pruned after 30 days.
- **Uptime is truncated, never rounded up**: 99.996 % must not read as 100 %.
- **No ORM**: every query is plain SQL in `packages/db`.

## Tests

168 tests in 15 files: the pure core with no mocks, and integration tests that create a throwaway database per
file on a real PostgreSQL (8 workers claiming 40 jobs with no duplicates, lease takeover, retries, webhook
redelivery with the same idempotency key, SSE streaming, the whole API with authentication). CI runs them with a Postgres service on Node 20, 22 and 24, next to the typecheck, the colour-contrast check (`npm run check:contrast`) and the production builds.

Checked by hand on 2026-11-16, not automated: three worker processes sharing one database for about five minutes ran 107 counted checks with no job executed twice, no stuck lease and gaps between checks that match the interval and its jitter. Not tested: a real screen reader, browsers other than Chromium, and several worker containers.

## Security notes

Write endpoints need an API key (only its SHA-256 is stored). Monitors may point at private addresses by design,
so **do not give admin keys to people you do not trust** until the [SSRF guard](docs/issues/10-ssrf-guard.md) exists.
The demo key is a placeholder; set your own with `FARO_BOOTSTRAP_API_KEY` or `npm run create-key`.
`docker-compose.yml` publishes every port on `127.0.0.1` only. If you deploy the stack anywhere reachable, replace the demo API key and the database password (`POSTGRES_PASSWORD`) first and put TLS in front of it.

## Roadmap

Built on purpose as open issues, easiest first: [SSRF guard](docs/issues/10-ssrf-guard.md),
[rate limiting](docs/issues/05-rate-limiting.md), [TLS expiry checks](docs/issues/03-tls-certificate-expiry.md),
[email alerts](docs/issues/02-email-alerts-smtp.md), [maintenance windows](docs/issues/04-maintenance-windows.md),
[k6 load test](docs/issues/09-k6-load-test.md), [live demo deploy](docs/issues/07-deploy-terraform-fly.md),
[OpenTelemetry](docs/issues/08-opentelemetry-tracing.md), [multi-region quorum](docs/issues/01-multi-region-checks-quorum.md),
[multi-tenant orgs with OAuth](docs/issues/06-multi-tenant-orgs-oauth.md).

## How this was built

The first version was written with an AI assistant (Claude) as a starting point, tests first for the domain
logic.

## License

MIT
