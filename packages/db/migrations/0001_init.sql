-- Faro initial schema.
-- Plain SQL on purpose: no ORM, so every query in the repo is visible and explainable.

-- ------------------------------------------------------------------ monitors
-- One row per thing we watch. The row also stores the incident state machine's state
-- (status, streaks), because the state machine runs inside the transaction that records a check.
CREATE TABLE monitors (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text        NOT NULL,
  description         text,
  kind                text        NOT NULL CHECK (kind IN ('http', 'tcp')),
  config              jsonb       NOT NULL,
  interval_seconds    integer     NOT NULL CHECK (interval_seconds BETWEEN 5 AND 86400),
  timeout_ms          integer     NOT NULL CHECK (timeout_ms BETWEEN 200 AND 60000),
  failure_threshold   integer     NOT NULL DEFAULT 3 CHECK (failure_threshold BETWEEN 1 AND 20),
  recovery_threshold  integer     NOT NULL DEFAULT 2 CHECK (recovery_threshold BETWEEN 1 AND 20),
  enabled             boolean     NOT NULL DEFAULT true,
  is_public           boolean     NOT NULL DEFAULT true,
  sort_order          integer     NOT NULL DEFAULT 0,

  -- scheduling
  next_run_at         timestamptz NOT NULL DEFAULT now(),

  -- state machine (owned by @faro/core, persisted here)
  status              text        NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown', 'up', 'down')),
  fail_streak         integer     NOT NULL DEFAULT 0,
  success_streak      integer     NOT NULL DEFAULT 0,
  streak_started_at   timestamptz,
  status_since        timestamptz,
  last_observed_at    timestamptz,
  last_latency_ms     integer,
  last_error          text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX monitors_name_key ON monitors (lower(name));
-- The scheduler asks "which enabled monitors are due?" every second.
CREATE INDEX monitors_due_idx ON monitors (next_run_at) WHERE enabled;

-- ------------------------------------------------------------------ the job queue
-- Pending and in-flight checks only. Finished jobs are deleted; history lives in check_results.
-- Workers claim rows with FOR UPDATE SKIP LOCKED (see docs/adr/0001-postgres-job-queue.md).
CREATE TABLE check_jobs (
  id             bigserial   PRIMARY KEY,
  monitor_id     uuid        NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  scheduled_for  timestamptz NOT NULL,
  run_at         timestamptz NOT NULL DEFAULT now(),
  attempt        integer     NOT NULL DEFAULT 1,
  locked_by      text,
  locked_until   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Enqueueing the same slot twice is a no-op: the scheduler is idempotent.
  UNIQUE (monitor_id, scheduled_for)
);

CREATE INDEX check_jobs_claim_idx ON check_jobs (run_at);
CREATE INDEX check_jobs_monitor_idx ON check_jobs (monitor_id);

-- ------------------------------------------------------------------ results
-- Every attempt is stored. `counted` marks the one that feeds the state machine and the uptime math
-- (the last attempt of a job); earlier failed attempts are retries and do not count.
CREATE TABLE check_results (
  id           bigserial   PRIMARY KEY,
  monitor_id   uuid        NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  job_id       bigint,
  attempt      integer     NOT NULL DEFAULT 1,
  checked_at   timestamptz NOT NULL,
  ok           boolean     NOT NULL,
  latency_ms   integer,
  status_code  integer,
  error        text,
  counted      boolean     NOT NULL,
  UNIQUE (job_id, attempt)
);

CREATE INDEX check_results_monitor_time_idx ON check_results (monitor_id, checked_at DESC);
CREATE INDEX check_results_checked_at_idx ON check_results (checked_at);

-- ------------------------------------------------------------------ daily rollups
-- One row per monitor per UTC day. The status page reads 90 of these instead of millions of results.
CREATE TABLE daily_rollups (
  monitor_id      uuid    NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  day             date    NOT NULL,
  total           integer NOT NULL,
  ok              integer NOT NULL,
  latency_sum_ms  bigint  NOT NULL DEFAULT 0,
  PRIMARY KEY (monitor_id, day)
);

-- ------------------------------------------------------------------ incidents
CREATE TABLE incidents (
  id           bigserial   PRIMARY KEY,
  monitor_id   uuid        NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  opened_at    timestamptz NOT NULL,
  resolved_at  timestamptz,
  cause        text,
  CHECK (resolved_at IS NULL OR resolved_at >= opened_at)
);

-- At most one open incident per monitor, enforced by the database and not only by application code.
CREATE UNIQUE INDEX incidents_one_open_per_monitor ON incidents (monitor_id) WHERE resolved_at IS NULL;
CREATE INDEX incidents_opened_idx ON incidents (opened_at DESC);

-- ------------------------------------------------------------------ notifications (transactional outbox)
CREATE TABLE webhook_endpoints (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL,
  url         text        NOT NULL,
  format      text        NOT NULL DEFAULT 'generic' CHECK (format IN ('slack', 'discord', 'generic')),
  enabled     boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox (
  id               bigserial   PRIMARY KEY,
  endpoint_id      uuid        NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
  event_type       text        NOT NULL,
  idempotency_key  text        NOT NULL,
  payload          jsonb       NOT NULL,
  status           text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  attempts         integer     NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  locked_by        text,
  locked_until     timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  delivered_at     timestamptz,
  -- The same incident event can never be queued twice for the same endpoint.
  UNIQUE (endpoint_id, idempotency_key)
);

CREATE INDEX outbox_due_idx ON outbox (next_attempt_at) WHERE status = 'pending';

-- ------------------------------------------------------------------ admin API keys
-- Only the SHA-256 of the key is stored. Keys are 192 random bits, so a fast hash is enough
-- (a slow password hash protects low-entropy secrets, which these are not).
CREATE TABLE api_keys (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text        NOT NULL,
  prefix        text        NOT NULL,
  key_hash      text        NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
