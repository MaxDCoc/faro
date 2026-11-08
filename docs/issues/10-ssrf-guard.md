# Block server-side request forgery (SSRF) in monitor and webhook targets

**Labels:** security
**Difficulty:** Medium (1 to 2 days)

## Context

Anyone with an API key can create a monitor pointing at `http://169.254.169.254/` (cloud metadata) or at an
internal service, and the result shows up on the public status page as up or down. Self-hosted monitors
legitimately watch private addresses, so the guard must be configurable, but **safe by default**.

## Acceptance criteria

- [ ] A pure `isDisallowedAddress(ip)` in `@faro/core` with a table-driven test: loopback, `0.0.0.0`, link-local `169.254.0.0/16`, RFC 1918, CGNAT `100.64.0.0/10`, IPv6 `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 such as `::ffff:127.0.0.1`.
- [ ] HTTP, TCP and webhook targets are refused when their **resolved** address is disallowed, unless `FARO_ALLOW_PRIVATE_TARGETS=true` or the host is in `FARO_TARGET_ALLOWLIST`.
- [ ] Validation happens when the monitor is created or updated **and again every time the check runs**: DNS can change after creation.
- [ ] Resolve once, then connect to that IP (keeping the `Host` header and TLS server name), so DNS rebinding cannot swap the address between the check and the connection.
- [ ] Redirects are followed manually and each hop is checked.
- [ ] Tests: a local server redirecting to `127.0.0.1` is blocked; the demo setup still works because the compose file sets the allow flag explicitly.
- [ ] Document the default and the flag in the README security section.

## Files to touch

`packages/core/src/netguard.ts` and its test, `apps/worker/src/checks/http.ts`, `apps/worker/src/checks/tcp.ts`,
`apps/worker/src/loops.ts` (`deliverWebhook`), `apps/api/src/routes/admin.ts`, `apps/worker/src/config.ts`, `docker-compose.yml`.

## Hints

`node:dns/promises` `lookup(host, { all: true })` returns every address; reject if **any** is disallowed. Use `undici`'s `Agent` with a custom `connect.lookup`, or connect to the IP yourself.
