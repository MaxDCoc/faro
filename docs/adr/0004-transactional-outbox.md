# ADR 0004: Notifications go through a transactional outbox, delivered at least once

Status: accepted. Date: 2026-11-08.

## Context

When an incident opens we must tell people (Slack, Discord, any webhook). Two failure modes are unacceptable:

- The incident is saved but the process dies before the message is sent: **a lost notification**.
- The message is sent but the transaction rolls back: **a notification for an incident that does not exist**.

Calling an HTTP endpoint inside a database transaction fixes neither (the network call cannot be rolled back).

## Decision

The **outbox pattern**. In the same transaction that opens or resolves the incident, `recordAttempt` inserts
one `outbox` row per enabled webhook. A separate loop in the worker claims due rows (`SKIP LOCKED`, like the
check queue), POSTs them and records the outcome.

- **Idempotent queueing**: `UNIQUE (endpoint_id, idempotency_key)` with keys like `incident:42:opened`.
  Replaying the same event inserts nothing.
- **At-least-once delivery**: if the worker dies after the POST but before marking the row delivered, the
  row is delivered again. Every request carries `Idempotency-Key`, so a receiver can ignore repeats.
- **Retries with exponential backoff and equal jitter** (`backoffDelayMs`: wait between half and all of
  `min(max, base * 2^attempt)`), 8 attempts by default.
- **Attempts are counted at claim time**, so a message that crashes the worker cannot be retried forever.
- **`classifyDelivery`** decides what a response means: 2xx is done; network errors, 408, 425, 429 and 5xx are
  retried; other 4xx and 3xx are final (`dead`), because they will not fix themselves. Redirects are not followed.
- Formats: Slack (`{text}`), Discord (`{embeds}`) and the raw event (`generic`), built by a pure function in
  `packages/core/src/notifications.ts`.

## Consequences

- Delivery is **at least once, not exactly once**. That is a property of every real network, and the
  idempotency key is how the receiver gets "effectively once".
- A webhook that is down for hours does not block anything: its rows wait in the table and show up in
  `faro_outbox_pending`; rows that gave up show in `faro_outbox_dead` and in `GET /api/admin/deliveries`.
- Adding another channel (email over SMTP, see `docs/issues/02-email-alerts-smtp.md`) means adding a delivery
  function, not changing how incidents are recorded.

## Where to read the code

`packages/db/src/outbox.ts`, `apps/worker/src/loops.ts` (`deliverWebhook`, `OutboxRunner`) and the test
"retries a failing webhook with the same idempotency key until it succeeds" in `apps/worker/test/pipeline.test.ts`.
