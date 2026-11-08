# Deploy a live demo (Fly.io, or Terraform on a VPS)

**Labels:** infrastructure, docs
**Difficulty:** Medium (1 to 2 days)

## Context

A repository people can click and use is worth more than one they have to clone. The Docker images exist
(`Dockerfile`, targets `api`, `worker`, `web`); this issue gets them running on the internet.

## Acceptance criteria

- [ ] Fly.io configuration (`fly.api.toml`, `fly.worker.toml`, `fly.web.toml`, or one app with process groups), a Postgres (Fly Postgres or Neon) and secrets set with `fly secrets set` (never committed).
- [ ] Health checks on `/healthz`; the worker's metrics port stays private.
- [ ] Migrations run safely on deploy (the code already takes an advisory lock, so two instances can start together).
- [ ] A GitHub Actions workflow `deploy.yml` that deploys on a version tag using a `FLY_API_TOKEN` repository secret.
- [ ] The demo runs with `FARO_SEED_DEMO=true` and a visible `FARO_DEMO_NOTICE`, and its admin key is **not** the default demo key.
- [ ] README gets a "Live demo" link and a short "Deploy your own" section.
- [ ] Alternative accepted: a Terraform module that provisions one VPS and runs `docker compose` on it.

## Files to touch

`fly.*.toml`, `.github/workflows/deploy.yml`, `README.md`, possibly `infra/terraform/`.

## Hints

`docker compose up --build` was verified on a Windows machine on 2026-11-08, but never on a Linux host or in the
cloud. Expect small differences there (the host ports, how the demo key is set, memory limits on a small VM) and
fix them as part of this issue.
