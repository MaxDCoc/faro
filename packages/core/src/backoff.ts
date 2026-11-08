export type Rng = () => number;

export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
}

/**
 * Exponential backoff with "equal jitter": the ceiling doubles on every attempt (capped at maxMs) and
 * we wait between half of it and all of it. The random half stops a crowd of failed deliveries from
 * retrying in lockstep; the fixed half guarantees a retry never fires instantly.
 */
export function backoffDelayMs(attempt: number, opts: BackoffOptions, rng: Rng = Math.random): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(`attempt must be an integer >= 1 (got ${attempt})`);
  }
  const ceiling = Math.min(opts.maxMs, opts.baseMs * 2 ** (attempt - 1));
  return Math.round(ceiling / 2 + (rng() * ceiling) / 2);
}

/** Spreads an interval by +/- ratio so a thousand monitors do not all fire in the same second. */
export function jitterIntervalMs(intervalMs: number, ratio: number, rng: Rng = Math.random): number {
  return Math.round(intervalMs * (1 + (rng() * 2 - 1) * ratio));
}
