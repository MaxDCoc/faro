# Add a TLS certificate expiry monitor

**Labels:** enhancement, monitors
**Difficulty:** Medium (1 to 2 days)

## Context

The classic outage nobody sees coming is an expired certificate. A monitor that connects over TLS and reports
how many days are left lets the team fix it weeks before users notice.

## Acceptance criteria

- [ ] New monitor kind `tls` with `{ host, port (default 443), warnDays (default 14) }` in the zod discriminated union and in the `monitors.kind` check constraint.
- [ ] `apps/worker/src/checks/tls.ts` connects with `node:tls` and `rejectUnauthorized: true`, so an invalid chain or hostname mismatch fails. The result's error text says what is wrong, for example `certificate expired 3 days ago`.
- [ ] A certificate with fewer than `warnDays` left is still a successful check but the monitor is shown as **degraded** with the days left, without opening an incident. Decide how to carry "ok with a warning" through `CheckOutcome` and the state, and write an ADR.
- [ ] Unit tests with certificates created in the test (a self-signed one, an expired one, a wrong-host one), no network access needed.
- [ ] The admin form supports the new kind and the status page shows the days left.

## Files to touch

- `packages/core/src/schemas.ts`, `packages/core/src/status.ts`
- `packages/db/migrations/0002_tls_kind.sql`, `packages/db/src/types.ts`
- `apps/worker/src/checks/tls.ts`, `apps/worker/src/checks/index.ts`, `apps/worker/test/checks.test.ts`
- `apps/web/src/pages/Admin.tsx`, `apps/web/src/components/MonitorRow.tsx`

## Hints

Copy the shape of `runTcpCheck`: a promise that settles exactly once, with a timeout. `tlsSocket.getPeerCertificate()` gives `valid_to`.
