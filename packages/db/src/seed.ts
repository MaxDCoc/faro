import { createMonitorSchema, dayKey, type CreateMonitor } from '@faro/core';
import { ensureApiKey } from './admin';
import { createMonitor } from './monitors';
import type { Pool } from './pool';

export type SeedOptions = {
  /** How the worker reaches the API, e.g. http://api:8787 inside Docker, http://localhost:8787 on a laptop. */
  apiBase: string;
  /** How the worker reaches the web app. */
  webBase: string;
  pgHost: string;
  pgPort: number;
  /** Demo admin key, created if missing. */
  bootstrapKey?: string;
  now?: Date;
};

type Outage = { daysAgo: number; startHourUtc: number; minutes: number; cause: string };
type DemoMonitor = { input: unknown; outages: Outage[]; typicalLatencyMs: number };

/** Small deterministic PRNG, so the synthetic history looks the same on every machine. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function demoMonitors(opts: SeedOptions): DemoMonitor[] {
  return [
    {
      typicalLatencyMs: 14,
      outages: [{ daysAgo: 11, startHourUtc: 14, minutes: 14, cause: 'HTTP 502 (expected 200-299)' }],
      input: {
        kind: 'http',
        name: 'Faro API',
        description: 'Public HTTP API and OpenAPI docs',
        intervalSeconds: 10,
        timeoutMs: 5000,
        config: { url: `${opts.apiBase}/healthz`, keyword: '"ok"' },
      },
    },
    {
      typicalLatencyMs: 6,
      outages: [],
      input: {
        kind: 'http',
        name: 'Status page',
        description: 'This page, served by nginx',
        intervalSeconds: 10,
        timeoutMs: 5000,
        config: { url: `${opts.webBase}/` },
      },
    },
    {
      typicalLatencyMs: 2,
      outages: [{ daysAgo: 23, startHourUtc: 3, minutes: 6, cause: 'connect ECONNREFUSED' }],
      input: {
        kind: 'tcp',
        name: 'PostgreSQL',
        description: 'Primary database',
        intervalSeconds: 15,
        timeoutMs: 3000,
        config: { host: opts.pgHost, port: opts.pgPort },
      },
    },
    {
      typicalLatencyMs: 18,
      outages: [
        { daysAgo: 4, startHourUtc: 9, minutes: 38, cause: 'HTTP 503 (expected 200-299)' },
        { daysAgo: 17, startHourUtc: 20, minutes: 9, cause: 'timeout after 5000 ms' },
      ],
      input: {
        kind: 'http',
        name: 'Payments API (demo outage)',
        description: 'Deliberately failing: its URL always answers 503, so this page shows a real incident',
        intervalSeconds: 10,
        timeoutMs: 5000,
        config: { url: `${opts.apiBase}/demo/status/503` },
      },
    },
  ];
}

/**
 * Seeds the demo, once. If the database already has monitors it does nothing.
 *
 * The 90-day history is SYNTHETIC: it is generated here so the status page does not look empty on
 * the first run. Everything from the moment the worker starts is real. The API reports a notice
 * (FARO_DEMO_NOTICE) so the page says so.
 */
export async function seedDemo(pool: Pool, opts: SeedOptions): Promise<{ seeded: boolean }> {
  if (opts.bootstrapKey) await ensureApiKey(pool, 'demo key', opts.bootstrapKey);

  const { rows } = await pool.query('SELECT count(*)::int AS count FROM monitors');
  if (rows[0].count > 0) return { seeded: false };

  const now = opts.now ?? new Date();
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  for (const [index, demo] of demoMonitors(opts).entries()) {
    const input: CreateMonitor = createMonitorSchema.parse(demo.input);
    const monitor = await createMonitor(pool, input);
    const rng = mulberry32(1000 + index * 7919);
    const perDay = Math.round(86_400 / input.intervalSeconds);

    const days: string[] = [];
    const totals: number[] = [];
    const oks: number[] = [];

    for (let ago = 89; ago >= 1; ago--) {
      let failed = 0;
      const roll = rng();
      if (roll < 0.07) failed = 10 + Math.floor(rng() * 50); // a visible blip
      else if (roll < 0.3) failed = Math.floor(rng() * 4); // a few failed checks, absorbed by retries
      for (const outage of demo.outages) {
        if (outage.daysAgo === ago) failed += Math.round((outage.minutes * 60) / input.intervalSeconds);
      }
      days.push(dayKey(new Date(midnight - ago * 86_400_000)));
      totals.push(perDay);
      oks.push(Math.max(0, perDay - failed));
    }

    await pool.query(
      `INSERT INTO daily_rollups (monitor_id, day, total, ok, latency_sum_ms)
       SELECT $1, d.day::date, d.total, d.ok, d.ok::bigint * $2::int
         FROM unnest($3::text[], $4::int[], $5::int[]) AS d(day, total, ok)
       ON CONFLICT DO NOTHING`,
      [monitor.id, demo.typicalLatencyMs, days, totals, oks],
    );

    for (const outage of demo.outages) {
      const openedAt = new Date(midnight - outage.daysAgo * 86_400_000 + outage.startHourUtc * 3_600_000);
      const resolvedAt = new Date(openedAt.getTime() + outage.minutes * 60_000);
      await pool.query(`INSERT INTO incidents (monitor_id, opened_at, resolved_at, cause) VALUES ($1, $2, $3, $4)`, [
        monitor.id,
        openedAt,
        resolvedAt,
        outage.cause,
      ]);
    }
  }
  return { seeded: true };
}
