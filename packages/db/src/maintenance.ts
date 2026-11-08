import type { Queryable } from './pool';

/**
 * Recomputes today's and yesterday's daily rollups from the raw results. It is a full recompute
 * rather than an increment, so it is idempotent: running it twice, or after a crash, gives the
 * same numbers. Only `counted` results are used, because retried attempts are not outages.
 */
export async function rollupRecent(db: Queryable, days = 2): Promise<number> {
  const { rowCount } = await db.query(
    `INSERT INTO daily_rollups (monitor_id, day, total, ok, latency_sum_ms)
     SELECT monitor_id,
            (checked_at AT TIME ZONE 'UTC')::date AS day,
            count(*)::int,
            (count(*) FILTER (WHERE ok))::int,
            COALESCE(sum(latency_ms) FILTER (WHERE ok), 0)::bigint
       FROM check_results
      WHERE counted
        AND checked_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => $1::int - 1)) AT TIME ZONE 'UTC'
      GROUP BY monitor_id, day
     ON CONFLICT (monitor_id, day) DO UPDATE
       SET total = EXCLUDED.total, ok = EXCLUDED.ok, latency_sum_ms = EXCLUDED.latency_sum_ms`,
    [days],
  );
  return rowCount ?? 0;
}

export type PruneResult = { results: number; outbox: number };

/** Raw results are kept for a while; the rollups keep the long-term numbers. */
export async function prune(db: Queryable, opts: { resultDays: number; outboxDays: number }): Promise<PruneResult> {
  const results = await db.query('DELETE FROM check_results WHERE checked_at < now() - make_interval(days => $1::int)', [
    opts.resultDays,
  ]);
  const outbox = await db.query(
    `DELETE FROM outbox WHERE status <> 'pending' AND created_at < now() - make_interval(days => $1::int)`,
    [opts.outboxDays],
  );
  return { results: results.rowCount ?? 0, outbox: outbox.rowCount ?? 0 };
}
