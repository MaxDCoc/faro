/** One UTC day of checks for one monitor. This is also the shape of a row in `daily_rollups`. */
export interface DayBucket {
  /** YYYY-MM-DD in UTC. */
  day: string;
  total: number;
  ok: number;
}

export type DayLevel = 'nodata' | 'ok' | 'minor' | 'major';

const DAY_MS = 86_400_000;

export function uptimePercent(ok: number, total: number): number | null {
  return total > 0 ? (ok / total) * 100 : null;
}

/**
 * "99.99%" never rounds up to "100%". A status page that rounds 99.996 to 100.00 is lying,
 * so we truncate. The epsilon absorbs floating point noise (99.99 * 100 = 9998.999999999998).
 */
export function formatUptime(percent: number | null): string {
  if (percent === null) return 'n/a';
  if (percent >= 100) return '100%';
  if (percent <= 0) return '0%';
  const truncated = Math.floor(percent * 100 + 1e-9) / 100;
  return `${truncated.toFixed(2)}%`;
}

export function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Exactly `days` buckets ending today (UTC), oldest first. Days without data are zeros. */
export function fillDays(rows: DayBucket[], days: number, today: Date): DayBucket[] {
  const byDay = new Map(rows.map((row) => [row.day, row] as const));
  const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const out: DayBucket[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = dayKey(new Date(end - i * DAY_MS));
    out.push(byDay.get(day) ?? { day, total: 0, ok: 0 });
  }
  return out;
}

/** Integer arithmetic on purpose: no floating point surprises at the 99.9% boundary. */
export function dayLevel(bucket: DayBucket): DayLevel {
  if (bucket.total === 0) return 'nodata';
  if (bucket.ok * 1000 >= bucket.total * 999) return 'ok';
  if (bucket.ok * 100 >= bucket.total * 95) return 'minor';
  return 'major';
}

/** Weighted by number of checks. Averaging daily percentages would overweight quiet days. */
export function aggregateUptime(days: DayBucket[]): number | null {
  let ok = 0;
  let total = 0;
  for (const day of days) {
    ok += day.ok;
    total += day.total;
  }
  return uptimePercent(ok, total);
}

/** Nearest-rank percentile. Returns null for an empty list. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}
