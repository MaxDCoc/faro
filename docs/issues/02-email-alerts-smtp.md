# Send incident alerts by email over SMTP (Mailpit for local development)

**Labels:** enhancement, notifications
**Difficulty:** Medium (1 to 2 days)

## Context

Notifications only reach Slack, Discord and generic webhooks. Many teams still want an email. The outbox
(ADR 0004) already gives retries, backoff and idempotency, so email is a new *delivery function*, not a new pipeline.

## Acceptance criteria

- [ ] A notification endpoint can be of kind `email` with an address (rename `webhook_endpoints` or add a `kind` column; keep existing rows working).
- [ ] A pure `buildEmail(event)` in `@faro/core` returns subject, plain-text and HTML bodies, unit tested for opened, resolved and test events.
- [ ] The worker sends through `nodemailer` using `SMTP_URL`. The `Message-ID` is derived from the idempotency key, so a re-delivery is recognisable as the same message.
- [ ] `docker-compose.yml` has a `mailpit` service (SMTP on 1025, web UI on 8025) and `.env.example` documents `SMTP_URL`.
- [ ] The admin API and UI can add an email recipient and send a test message.
- [ ] Integration test against a fake SMTP server (the `smtp-server` package): the message arrives, and a retried delivery keeps the same `Message-ID`.
- [ ] A 4xx SMTP reply (permanent failure) marks the row `dead` instead of retrying forever.

## Files to touch

- `packages/db/migrations/0002_email.sql`, `packages/db/src/admin.ts`, `packages/db/src/outbox.ts`
- `packages/core/src/notifications.ts`, `packages/core/src/schemas.ts`
- `apps/worker/src/loops.ts`, `apps/worker/src/config.ts`
- `apps/api/src/routes/admin.ts`, `apps/web/src/pages/Admin.tsx`
- `docker-compose.yml`, `.env.example`

## Hints

Look at how `deliverWebhook` returns a verdict (`ok`, `retry`, `dead`) and make the email sender return the same
shape. Everything after that (backoff, attempts, metrics) is already done.
