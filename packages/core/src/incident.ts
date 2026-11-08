import type { HealthStatus } from './types';

/**
 * The incident state machine. It is a pure function: (state, observation, policy) -> new state + events.
 * No clock, no database, no randomness. The database layer stores the state, calls this function inside
 * a transaction and persists the events it returns.
 *
 * Why consecutive counters? They are hysteresis, like a thermostat. One bad check does not open an
 * incident and one good check does not close it, so a service that flaps does not page anyone every
 * thirty seconds.
 */

export interface HealthState {
  status: HealthStatus;
  /** Consecutive failures ending at the last observation (0 after a success). */
  failStreak: number;
  /** Consecutive successes ending at the last observation (0 after a failure). */
  successStreak: number;
  /** When the current run of identical results started. Used to date incidents accurately. */
  streakStartedAt: Date | null;
  /** When `status` last changed. */
  statusSince: Date | null;
  /** Newest observation applied. Older or equal observations are ignored (idempotency). */
  lastObservedAt: Date | null;
}

export interface IncidentPolicy {
  /** Consecutive failures that open an incident. */
  failureThreshold: number;
  /** Consecutive successes that resolve it. */
  recoveryThreshold: number;
}

export interface Observation {
  ok: boolean;
  at: Date;
  error?: string | null;
}

export type IncidentEvent =
  | {
      type: 'incident.opened';
      /** The first failure of the streak: when the outage really started. */
      openedAt: Date;
      /** The failure that crossed the threshold: when we became sure. */
      detectedAt: Date;
      cause: string | null;
    }
  | {
      type: 'incident.resolved';
      /** The first success of the recovery streak: when the service really came back. */
      resolvedAt: Date;
      /** The success that crossed the threshold: when we became sure. */
      confirmedAt: Date;
    };

export interface StepResult {
  state: HealthState;
  events: IncidentEvent[];
  /** True when the observation was a duplicate or arrived out of order and nothing changed. */
  ignored: boolean;
}

export function initialHealth(): HealthState {
  return {
    status: 'unknown',
    failStreak: 0,
    successStreak: 0,
    streakStartedAt: null,
    statusSince: null,
    lastObservedAt: null,
  };
}

function assertPolicy(policy: IncidentPolicy): void {
  for (const key of ['failureThreshold', 'recoveryThreshold'] as const) {
    const value = policy[key];
    if (!Number.isInteger(value) || value < 1) {
      throw new RangeError(`${key} must be an integer >= 1 (got ${value})`);
    }
  }
}

export function applyObservation(prev: HealthState, obs: Observation, policy: IncidentPolicy): StepResult {
  assertPolicy(policy);

  // At-least-once delivery means the same result can show up twice, or a slow worker can report
  // after a faster one. Both are ignored, so applying a result is idempotent.
  if (prev.lastObservedAt && obs.at.getTime() <= prev.lastObservedAt.getTime()) {
    return { state: prev, events: [], ignored: true };
  }

  const failStreak = obs.ok ? 0 : prev.failStreak + 1;
  const successStreak = obs.ok ? prev.successStreak + 1 : 0;
  const continuesRun = obs.ok ? prev.successStreak > 0 : prev.failStreak > 0;
  const streakStartedAt = continuesRun && prev.streakStartedAt ? prev.streakStartedAt : obs.at;

  let status = prev.status;
  let statusSince = prev.statusSince;
  const events: IncidentEvent[] = [];

  if (obs.ok) {
    if (prev.status === 'unknown') {
      status = 'up';
      statusSince = obs.at;
    } else if (prev.status === 'down' && successStreak >= policy.recoveryThreshold) {
      status = 'up';
      statusSince = streakStartedAt;
      events.push({ type: 'incident.resolved', resolvedAt: streakStartedAt, confirmedAt: obs.at });
    }
  } else if (prev.status !== 'down' && failStreak >= policy.failureThreshold) {
    status = 'down';
    statusSince = streakStartedAt;
    events.push({
      type: 'incident.opened',
      openedAt: streakStartedAt,
      detectedAt: obs.at,
      cause: obs.error ?? null,
    });
  }

  return {
    state: { status, failStreak, successStreak, streakStartedAt, statusSince, lastObservedAt: obs.at },
    events,
    ignored: false,
  };
}
