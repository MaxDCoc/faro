# ADR 0002: Incidents come from a small pure state machine with hysteresis

Status: accepted. Date: 2026-11-08.

## Context

A single failed check is usually noise: a dropped packet, a deploy, a slow DNS answer. Paging someone (or
turning the status page red) for every failure is worse than useless. The opposite mistake is just as bad:
closing an incident on the first success of a service that is still flapping.

## Decision

`packages/core/src/incident.ts` exposes one function:

```ts
applyObservation(state, { ok, at, error }, { failureThreshold: N, recoveryThreshold: M })
  -> { state, events, ignored }
```

- It opens an incident after **N consecutive failures** and resolves it after **M consecutive successes**.
  Any result of the opposite kind resets the counter. That asymmetry is hysteresis, the same idea as a
  thermostat: the system needs a real change, not a blip, to flip state.
- Incidents are dated from the **first failure of the streak** (when the outage really began), while
  `detectedAt` records when we became sure. Resolution is dated from the first success of the recovery streak.
- An observation that is **older than or equal to the last one applied is ignored**. Duplicate and
  out-of-order deliveries therefore cannot change the state.
- It is **pure**: no clock, no database, no randomness. The database layer loads the stored state inside the
  transaction that records the check, calls the function, and persists the new state and the events.
- "Degraded" on the status page is not a machine state. It is derived (`status = up` with a failure streak
  above zero) in `packages/core/src/status.ts`.
- The retry before a failure counts is *not* in the machine either. The worker retries inside the job
  (see ADR 0001), and only the last attempt becomes an observation.

## Alternatives considered

- **Percentage over a sliding window** ("open if more than 50 percent of the last 10 checks failed"): harder
  to explain, harder to date an incident, and the same service can open and close repeatedly around the threshold.
- **EWMA or latency-based anomaly detection**: valuable later, but opaque as a first version.
- **Letting the database compute it with SQL window functions**: possible, but not unit-testable without a database.

## Consequences

- The behaviour is covered by 20 fast unit tests with no mocks (`packages/core/test/incident.test.ts`),
  including 100 alternating results that must never open or close an incident.
- The cost of detection is N checks: with a 60-second interval and N = 3, an outage is announced about
  three minutes after it starts. Per-monitor thresholds let a team trade detection time for noise.
