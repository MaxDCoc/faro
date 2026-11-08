import { describe, expect, it } from 'vitest';
import { backoffDelayMs, jitterIntervalMs } from '../src/backoff';

const opts = { baseMs: 1000, maxMs: 60_000 };

describe('backoffDelayMs (exponential, equal jitter)', () => {
  it('doubles the ceiling on every attempt', () => {
    const high = () => 0.999999;
    expect(backoffDelayMs(1, opts, high)).toBeLessThanOrEqual(1000);
    expect(backoffDelayMs(2, opts, high)).toBeLessThanOrEqual(2000);
    expect(backoffDelayMs(3, opts, high)).toBeLessThanOrEqual(4000);
    expect(backoffDelayMs(3, opts, high)).toBeGreaterThan(3900);
  });

  it('always waits at least half of the ceiling, so retries never fire instantly', () => {
    const low = () => 0;
    expect(backoffDelayMs(1, opts, low)).toBe(500);
    expect(backoffDelayMs(4, opts, low)).toBe(4000);
  });

  it('never exceeds maxMs', () => {
    const high = () => 0.999999;
    expect(backoffDelayMs(30, opts, high)).toBeLessThanOrEqual(60_000);
    expect(backoffDelayMs(30, opts, () => 0)).toBe(30_000);
  });

  it('returns whole milliseconds', () => {
    expect(Number.isInteger(backoffDelayMs(3, opts, () => 0.123456))).toBe(true);
  });

  it('rejects attempts below 1', () => {
    expect(() => backoffDelayMs(0, opts)).toThrow(/attempt/);
  });
});

describe('jitterIntervalMs', () => {
  it('returns the interval itself when the random draw is in the middle', () => {
    expect(jitterIntervalMs(60_000, 0.1, () => 0.5)).toBe(60_000);
  });

  it('spreads the interval by +/- ratio', () => {
    expect(jitterIntervalMs(60_000, 0.1, () => 0)).toBe(54_000);
    expect(jitterIntervalMs(60_000, 0.1, () => 1)).toBe(66_000);
  });

  it('does nothing when the ratio is 0', () => {
    expect(jitterIntervalMs(10_000, 0, () => 0.9)).toBe(10_000);
  });
});
