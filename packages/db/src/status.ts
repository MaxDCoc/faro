import {
  aggregateUptime,
  dayKey,
  displayStatus,
  fillDays,
  overallStatus,
  type DayBucket,
  type PublicIncident,
  type PublicMonitor,
  type StatusPage,
} from '@faro/core';
import type { Queryable } from './pool';

export type StatusOptions = {
  title: string;
  demoNotice?: string | null;
  /** Injectable for tests. */
  now?: Date;
  days?: number;
  recentLimit?: number;
  incidentDays?: number;
};

/** Everything the public status page needs, in three queries (no N+1). */
export async function getStatusPage(db: Queryable, opts: StatusOptions): Promise<StatusPage> {
  const now = opts.now ?? new Date();
  const days = opts.days ?? 90;
  const recentLimit = opts.recentLimit ?? 60;
  const incidentDays = opts.incidentDays ?? 30;
  const since = dayKey(new Date(now.getTime() - (days - 1) * 86_400_000));

  const monitorRows = (
    await db.query(`SELECT * FROM monitors WHERE enabled AND is_public ORDER BY sort_order, created_at, name`)
  ).rows;
  const ids: string[] = monitorRows.map((row) => row.id);

  const [rollups, recents, incidents] = await Promise.all([
    db.query(
      `SELECT monitor_id, day::text AS day, total, ok
         FROM daily_rollups
        WHERE monitor_id = ANY($1) AND day >= $2::date`,
      [ids, since],
    ),
    // One indexed lookup per monitor instead of scanning every result.
    db.query(
      `SELECT m.id AS monitor_id, r.checked_at, r.ok, r.latency_ms
         FROM monitors m
        CROSS JOIN LATERAL (
          SELECT checked_at, ok, latency_ms
            FROM check_results
           WHERE monitor_id = m.id AND counted
           ORDER BY checked_at DESC
           LIMIT $2
        ) r
        WHERE m.id = ANY($1)`,
      [ids, recentLimit],
    ),
    db.query(
      `SELECT i.id, i.monitor_id, m.name AS monitor_name, i.opened_at, i.resolved_at, i.cause
         FROM incidents i
         JOIN monitors m ON m.id = i.monitor_id
        WHERE m.is_public AND m.enabled
          AND (i.resolved_at IS NULL OR i.opened_at >= $1::timestamptz - make_interval(days => $2::int))
        ORDER BY (i.resolved_at IS NULL) DESC, i.opened_at DESC
        LIMIT 100`,
      [now, incidentDays],
    ),
  ]);

  const rollupsByMonitor = new Map<string, DayBucket[]>();
  for (const row of rollups.rows) {
    const list = rollupsByMonitor.get(row.monitor_id) ?? [];
    list.push({ day: row.day, total: row.total, ok: row.ok });
    rollupsByMonitor.set(row.monitor_id, list);
  }

  const recentByMonitor = new Map<string, { at: string; ok: boolean; latencyMs: number | null }[]>();
  for (const row of recents.rows) {
    const list = recentByMonitor.get(row.monitor_id) ?? [];
    list.push({ at: row.checked_at.toISOString(), ok: row.ok, latencyMs: row.latency_ms });
    recentByMonitor.set(row.monitor_id, list);
  }

  const monitors: PublicMonitor[] = monitorRows.map((row) => {
    const filled = fillDays(rollupsByMonitor.get(row.id) ?? [], days, now);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      kind: row.kind,
      status: displayStatus({ status: row.status, failStreak: row.fail_streak }),
      since: row.status_since ? row.status_since.toISOString() : null,
      lastCheckedAt: row.last_observed_at ? row.last_observed_at.toISOString() : null,
      latencyMs: row.last_latency_ms,
      uptime90d: aggregateUptime(filled),
      days: filled,
      // Fetched newest-first for the LIMIT; the chart wants oldest-first.
      recent: (recentByMonitor.get(row.id) ?? []).reverse(),
    };
  });

  const publicIncidents: PublicIncident[] = incidents.rows.map((row) => ({
    id: row.id,
    monitorId: row.monitor_id,
    monitorName: row.monitor_name,
    openedAt: row.opened_at.toISOString(),
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
    cause: row.cause,
  }));

  return {
    title: opts.title,
    generatedAt: now.toISOString(),
    overall: overallStatus(monitors.map((monitor) => monitor.status)),
    demoNotice: opts.demoNotice ?? null,
    monitors,
    incidents: publicIncidents,
  };
}
