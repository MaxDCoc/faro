import { describe, expect, it } from 'vitest';
import {
  applyObservation,
  initialHealth,
  type HealthState,
  type IncidentEvent,
  type IncidentPolicy,
  type Observation,
} from '../src/incident';

const policy: IncidentPolicy = { failureThreshold: 3, recoveryThreshold: 2 };
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
/** Observation number n happens n * 10 seconds after T0. */
const at = (n: number) => new Date(T0 + n * 10_000);
const ok = (n: number): Observation => ({ ok: true, at: at(n) });
const fail = (n: number, error = 'HTTP 503'): Observation => ({ ok: false, at: at(n), error });

function run(observations: Observation[], p: IncidentPolicy = policy, start: HealthState = initialHealth()) {
  let state = start;
  const events: IncidentEvent[] = [];
  for (const observation of observations) {
    const step = applyObservation(state, observation, p);
    state = step.state;
    events.push(...step.events);
  }
  return { state, events };
}

const types = (events: IncidentEvent[]) => events.map((e) => e.type);

describe('incident state machine', () => {
  describe('initial state', () => {
    it('starts unknown with no streaks', () => {
      expect(initialHealth()).toEqual({
        status: 'unknown',
        failStreak: 0,
        successStreak: 0,
        streakStartedAt: null,
        statusSince: null,
        lastObservedAt: null,
      });
    });

    it('turns up on the first success without emitting anything', () => {
      const { state, events } = run([ok(0)]);
      expect(state.status).toBe('up');
      expect(state.statusSince).toEqual(at(0));
      expect(events).toEqual([]);
    });

    it('stays unknown while failures are below the threshold', () => {
      const { state, events } = run([fail(0), fail(1)]);
      expect(state.status).toBe('unknown');
      expect(state.failStreak).toBe(2);
      expect(events).toEqual([]);
    });
  });

  describe('opening an incident', () => {
    it('opens on the Nth consecutive failure, dated from the first failure of the streak', () => {
      const { state, events } = run([ok(0), fail(1), fail(2), fail(3, 'connect ECONNREFUSED')]);
      expect(state.status).toBe('down');
      expect(state.statusSince).toEqual(at(1));
      expect(events).toEqual([
        { type: 'incident.opened', openedAt: at(1), detectedAt: at(3), cause: 'connect ECONNREFUSED' },
      ]);
    });

    it('does not open when a success interrupts the failures', () => {
      const { state, events } = run([fail(0), fail(1), ok(2), fail(3), fail(4)]);
      expect(state.status).toBe('up');
      expect(events).toEqual([]);
    });

    it('opens immediately when the threshold is 1', () => {
      const { events } = run([fail(0)], { failureThreshold: 1, recoveryThreshold: 1 });
      expect(types(events)).toEqual(['incident.opened']);
    });

    it('emits a single incident while the failures continue', () => {
      const { state, events } = run(Array.from({ length: 20 }, (_, i) => fail(i)));
      expect(types(events)).toEqual(['incident.opened']);
      expect(state.status).toBe('down');
      expect(state.failStreak).toBe(20);
    });

    it('records no cause when the failing observation has no error', () => {
      const { events } = run([
        { ok: false, at: at(0) },
        { ok: false, at: at(1) },
        { ok: false, at: at(2) },
      ]);
      expect(events[0]).toMatchObject({ type: 'incident.opened', cause: null });
    });
  });

  describe('resolving an incident', () => {
    it('resolves after M consecutive successes, dated from the first success', () => {
      const { state, events } = run([fail(0), fail(1), fail(2), ok(3), ok(4)]);
      expect(types(events)).toEqual(['incident.opened', 'incident.resolved']);
      expect(events[1]).toEqual({ type: 'incident.resolved', resolvedAt: at(3), confirmedAt: at(4) });
      expect(state.status).toBe('up');
      expect(state.statusSince).toEqual(at(3));
    });

    it('does not resolve with fewer than M successes', () => {
      const { state, events } = run([fail(0), fail(1), fail(2), ok(3)]);
      expect(types(events)).toEqual(['incident.opened']);
      expect(state.status).toBe('down');
      expect(state.successStreak).toBe(1);
    });

    it('needs the successes to be consecutive', () => {
      const { state, events } = run([fail(0), fail(1), fail(2), ok(3), fail(4), ok(5)]);
      expect(types(events)).toEqual(['incident.opened']);
      expect(state.status).toBe('down');
    });

    it('resolves on the first success when the recovery threshold is 1', () => {
      const p = { failureThreshold: 2, recoveryThreshold: 1 };
      const { events } = run([fail(0), fail(1), ok(2)], p);
      expect(types(events)).toEqual(['incident.opened', 'incident.resolved']);
    });

    it('can open a new incident after recovering', () => {
      const { events } = run([fail(0), fail(1), fail(2), ok(3), ok(4), fail(5), fail(6), fail(7)]);
      expect(types(events)).toEqual(['incident.opened', 'incident.resolved', 'incident.opened']);
      expect(events[2]).toMatchObject({ openedAt: at(5), detectedAt: at(7) });
    });
  });

  describe('flapping', () => {
    it('never opens an incident when results alternate', () => {
      const alternating = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? fail(i) : ok(i)));
      const { state, events } = run(alternating);
      expect(events).toEqual([]);
      expect(state.status).toBe('up');
    });

    it('never resolves an incident while results alternate', () => {
      const down = [fail(0), fail(1), fail(2)];
      const flap = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? ok(3 + i) : fail(3 + i)));
      const { state, events } = run([...down, ...flap]);
      expect(types(events)).toEqual(['incident.opened']);
      expect(state.status).toBe('down');
    });
  });

  describe('idempotency and ordering', () => {
    it('ignores an observation it has already applied', () => {
      const first = applyObservation(initialHealth(), ok(5), policy);
      const again = applyObservation(first.state, ok(5), policy);
      expect(again.ignored).toBe(true);
      expect(again.state).toBe(first.state);
      expect(again.events).toEqual([]);
    });

    it('ignores an observation older than the last one applied', () => {
      const first = applyObservation(initialHealth(), ok(5), policy);
      const late = applyObservation(first.state, fail(4), policy);
      expect(late.ignored).toBe(true);
      expect(late.state).toBe(first.state);
    });

    it('does not mutate the state it is given', () => {
      const frozen = Object.freeze(initialHealth());
      expect(() => applyObservation(frozen, fail(0), policy)).not.toThrow();
      expect(frozen.failStreak).toBe(0);
    });
  });

  describe('policy validation', () => {
    it('rejects thresholds below 1', () => {
      expect(() => applyObservation(initialHealth(), ok(0), { failureThreshold: 0, recoveryThreshold: 1 })).toThrow(
        /failureThreshold/,
      );
      expect(() => applyObservation(initialHealth(), ok(0), { failureThreshold: 1, recoveryThreshold: 0 })).toThrow(
        /recoveryThreshold/,
      );
    });

    it('rejects non-integer thresholds', () => {
      expect(() => applyObservation(initialHealth(), ok(0), { failureThreshold: 1.5, recoveryThreshold: 1 })).toThrow(
        /failureThreshold/,
      );
    });
  });
});
