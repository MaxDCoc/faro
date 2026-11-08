# Faro

An open-source uptime monitor with a public status page. HTTP(S) and TCP checks, a Postgres-backed job
queue, an incident state machine, webhook notifications and live updates over Server-Sent Events.

> **Status: work in progress.** The core, database layer, worker, API and web app are built and tested.
> The Docker images, CI workflow and architecture docs are **not written yet**
> (see "What is missing"). Nothing here has been published or deployed.

## What works today

- **Monitors**: HTTP(S) (method, expected status range, timeout, optional keyword) and TCP port checks, each with its own interval.
- **Scheduler and workers**: due checks are claimed with `FOR UPDATE SKIP LOCKED`, with leases, a concurrency limit, timeouts, interval jitter, and one retry before a failure counts. Every attempt is stored.
- **Incident state machine** (`packages/core`, pure and unit tested): opens after N consecutive failures, resolves after M successes, ignores duplicate or out-of-order results.
- **Notifications**: Slack, Discord and generic webhooks through a transactional outbox, with exponential backoff, `Idempotency-Key` headers and at-least-once delivery.
- **Status page** (React + Vite): per-service state, 90-day uptime bars from daily rollups, latency sparkline, incident history, live updates, light and dark themes, keyboard accessible, mobile layout.
- **Admin**: hashed API keys protect every write endpoint; a small admin UI at `/admin`; OpenAPI docs at `/docs`.
- **Observability**: pino JSON logs, Prometheus `/metrics` (check-duration histogram, queue lag), `/healthz`.

## Run it (no Docker needed)

Requirements: Node 20.19 or newer.

```bash
npm install
npm run db:embedded        # a real PostgreSQL from npm on localhost:5433 (leave it running)
npm test                   # 168 tests, they use that Postgres
npm run dev                # api :8787, worker :9100 (metrics), web :5180
```

To see the demo data, start the API with the demo flags:

```bash
FARO_SEED_DEMO=true FARO_DEMO_ENDPOINTS=true FARO_BOOTSTRAP_API_KEY=faro_demo_key_change_me npm run dev
```

Then open http://localhost:5180 (status page), http://localhost:5180/admin (sign in with that key) and
http://localhost:8787/docs (OpenAPI). The 90-day history in demo mode is **synthetic**; every check after
the first start is real.

Create a real API key with `npm run create-key -- "my laptop"`.

With Docker installed you can use `npm run db:up` instead of `db:embedded`.

## Layout

```
packages/core    pure domain: state machine, uptime math, backoff, notification formatting, zod schemas
packages/db      migrations (plain SQL), job queue, outbox, rollups, queries, API keys, demo seed
apps/api         Fastify + zod + OpenAPI, SSE, metrics
apps/worker      scheduler, check runners, webhook delivery (a separate process, run as many as you like)
apps/web         React status page and admin
```

## Ports

The API uses **8787** (8080 is often taken by Apache or XAMPP). Web 5180, Postgres 5433, worker metrics 9100.

## What is missing

- `Dockerfile` for the api, worker and web targets that `docker-compose.yml` refers to (only the `postgres` service works today).
- `.env.example`, `.github/workflows/ci.yml`, architecture decision records and the `docs/issues/` backlog.
- A screenshot of the status page; the UI has been type-checked but not yet reviewed in a browser.
- Not built on purpose: multi-region checks, SMTP alerts, TLS expiry checks, maintenance windows, rate limiting, multi-tenant orgs, deploy recipes, OpenTelemetry, load testing.

## License

MIT
