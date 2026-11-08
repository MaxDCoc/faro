# Backlog: ready-to-paste GitHub issues

Ten features that are deliberately **not built**. Each file is one issue: the first heading is the title,
the rest is the body. To create them on GitHub, paste the title and the body (or script it with
`gh issue create --title "..." --body-file docs/issues/01-....md` once the repo is published).

| # | Issue | Difficulty | Touches |
| --- | --- | --- | --- |
| 10 | [SSRF guard for monitor and webhook targets](10-ssrf-guard.md) | Medium | core, worker, api |
| 05 | [Rate limiting without Redis](05-rate-limiting.md) | Medium | db, api |
| 03 | [TLS certificate expiry monitors](03-tls-certificate-expiry.md) | Medium | core, db, worker, web |
| 02 | [Email alerts over SMTP (Mailpit locally)](02-email-alerts-smtp.md) | Medium | core, db, worker, api, web |
| 04 | [Maintenance windows](04-maintenance-windows.md) | Medium | core, db, api, web |
| 09 | [k6 load test with 1,000 monitors](09-k6-load-test.md) | Medium | scripts, docs |
| 07 | [Deploy a live demo with Fly.io or Terraform](07-deploy-terraform-fly.md) | Medium | infra, CI |
| 08 | [OpenTelemetry tracing](08-opentelemetry-tracing.md) | Hard | api, worker, db |
| 01 | [Multi-region checks with quorum](01-multi-region-checks-quorum.md) | Hard | core, db, worker, web |
| 06 | [Multi-tenant orgs with OAuth login](06-multi-tenant-orgs-oauth.md) | Hard | everything |

Suggested order, easiest first: 10, 05, 03, 02, 04, 09, 07, 08, 01, 06. The first two teach you the
codebase's seams (a pure function in `core`, a hook in the API); the last two change the data model.

Every issue lists the files to touch and the tests that should prove it works. Write the failing test first.
