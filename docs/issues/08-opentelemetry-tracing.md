# OpenTelemetry tracing across the API, the queue and the worker

**Labels:** observability
**Difficulty:** Hard (2 to 4 days)

## Context

Logs and metrics say *that* something is slow. A trace says *where*: how long a job waited in the queue, how
long the check took, how long the transaction that records it took.

## Acceptance criteria

- [ ] OpenTelemetry SDK in the API and the worker, exporting over OTLP to `OTEL_EXPORTER_OTLP_ENDPOINT`. Tracing is fully disabled when that variable is unset (no overhead, no errors).
- [ ] HTTP server spans for Fastify, plus manual spans for: scheduler tick, claim, the check itself (attributes: monitor id, kind, outcome), the `recordAttempt` transaction, and each webhook delivery.
- [ ] Context crosses the queue: store a `traceparent` on `check_jobs` when enqueueing and continue the trace in the worker, so one trace covers enqueue, wait, check and record. The wait time must be visible as a gap or an attribute.
- [ ] `docker-compose.yml` has an `observability` profile with Jaeger all-in-one (UI on 16686).
- [ ] Pino log lines include `trace_id` and `span_id` when a span is active.
- [ ] `docs/` gets a screenshot of one complete trace and a paragraph on what it showed.

## Files to touch

`apps/api/src/tracing.ts`, `apps/worker/src/tracing.ts` (imported first in each `main.ts`), `packages/db/migrations/0002_traceparent.sql`,
`packages/db/src/queue.ts`, `apps/worker/src/loops.ts`, `docker-compose.yml`, `.env.example`.

## Hints

The esbuild bundle keeps third-party packages external, which is what OpenTelemetry's auto-instrumentation needs
in order to patch modules. Keep it that way.
