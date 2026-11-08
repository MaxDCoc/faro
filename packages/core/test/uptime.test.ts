import { describe, expect, it } from 'vitest';
import { aggregateUptime, dayKey, dayLevel, fillDays, formatUptime, percentile, uptimePercent } from '../src/uptime';

describe('uptimePercent', () => {
  it('is null when there are no checks', () => {
    expect(uptimePercent(0, 0)).toBeNull();
  });

  it('is ok / total as a percentage', () => {
    expect(uptimePercent(999, 1000)).toBeCloseTo(99.9, 10);
    expect(uptimePercent(0, 10)).toBe(0);
    expect(uptimePercent(10, 10)).toBe(100);
  });
});

describe('formatUptime', () => {
  it('says n/a when there is no data', () => {
    expect(formatUptime(null)).toBe('n/a');
  });

  it('shows exactly 100% only when it really is 100', () => {
    expect(formatUptime(100)).toBe('100%');
    expect(formatUptime(99.999)).toBe('99.99%');
  });

  it('truncates instead of rounding up, without floating point surprises', () => {
    expect(formatUptime(99.99)).toBe('99.99%');
    expect(formatUptime(99.995)).toBe('99.99%');
    expect(formatUptime(99.5)).toBe('99.50%');
    expect(formatUptime(12.3456)).toBe('12.34%');
  });

  it('shows 0% for total failure', () => {
    expect(formatUptime(0)).toBe('0%');
  });
});

describe('dayKey', () => {
  it('uses the UTC calendar day', () => {
    expect(dayKey(new Date('2026-03-05T23:59:59Z'))).toBe('2026-03-05');
    expect(dayKey(new Date('2026-03-06T00:00:00Z'))).toBe('2026-03-06');
  });
});

describe('fillDays', () => {
  const today = new Date('2026-03-10T15:00:00Z');

  it('returns exactly N days ending today, oldest first, filling the gaps with zeros', () => {
    const days = fillDays([{ day: '2026-03-09', total: 10, ok: 9 }], 5, today);
    expect(days.map((d) => d.day)).toEqual(['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10']);
    expect(days[3]).toEqual({ day: '2026-03-09', total: 10, ok: 9 });
    expect(days[0]).toEqual({ day: '2026-03-06', total: 0, ok: 0 });
  });

  it('crosses month boundaries correctly', () => {
    const days = fillDays([], 4, new Date('2026-03-02T01:00:00Z'));
    expect(days.map((d) => d.day)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  });

  it('drops rows outside the window', () => {
    const days = fillDays([{ day: '2025-01-01', total: 5, ok: 5 }], 3, today);
    expect(days.every((d) => d.total === 0)).toBe(true);
  });
});

describe('dayLevel', () => {
  it('has no data without checks', () => {
    expect(dayLevel({ day: 'x', total: 0, ok: 0 })).toBe('nodata');
  });

  it('classifies by uptime of the day', () => {
    expect(dayLevel({ day: 'x', total: 1000, ok: 1000 })).toBe('ok');
    expect(dayLevel({ day: 'x', total: 1000, ok: 999 })).toBe('ok');
    expect(dayLevel({ day: 'x', total: 1000, ok: 990 })).toBe('minor');
    expect(dayLevel({ day: 'x', total: 100, ok: 94 })).toBe('major');
    expect(dayLevel({ day: 'x', total: 100, ok: 0 })).toBe('major');
  });
});

describe('aggregateUptime', () => {
  it('weights days by the number of checks instead of averaging percentages', () => {
    const value = aggregateUptime([
      { day: 'a', total: 100, ok: 100 },
      { day: 'b', total: 1, ok: 0 },
    ]);
    expect(value).toBeCloseTo((100 / 101) * 100, 10);
  });

  it('is null without any check', () => {
    expect(aggregateUptime([{ day: 'a', total: 0, ok: 0 }])).toBeNull();
    expect(aggregateUptime([])).toBeNull();
  });
});

describe('percentile', () => {
  it('uses the nearest-rank method on unsorted input', () => {
    const values = [50, 10, 40, 20, 30];
    expect(percentile(values, 50)).toBe(30);
    expect(percentile(values, 95)).toBe(50);
    expect(percentile(values, 0)).toBe(10);
  });

  it('is null for an empty list', () => {
    expect(percentile([], 95)).toBeNull();
  });

  it('does not reorder the caller array', () => {
    const values = [3, 1, 2];
    percentile(values, 50);
    expect(values).toEqual([3, 1, 2]);
  });
});
