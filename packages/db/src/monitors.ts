import type { CreateMonitor, MonitorView, UpdateMonitor } from '@faro/core';
import { camelize, type Queryable } from './pool';
import type { MonitorRow } from './types';

export const mapMonitor = (row: Record<string, unknown>): MonitorRow => camelize<MonitorRow>(row);

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}

export async function createMonitor(db: Queryable, input: CreateMonitor): Promise<MonitorRow> {
  const { rows } = await db.query(
    `INSERT INTO monitors
       (name, description, kind, config, interval_seconds, timeout_ms,
        failure_threshold, recovery_threshold, enabled, is_public)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      input.name,
      input.description ?? null,
      input.kind,
      JSON.stringify(input.config),
      input.intervalSeconds,
      input.timeoutMs,
      input.failureThreshold,
      input.recoveryThreshold,
      input.enabled,
      input.isPublic,
    ],
  );
  return mapMonitor(rows[0]);
}

export async function listMonitors(db: Queryable): Promise<MonitorRow[]> {
  const { rows } = await db.query('SELECT * FROM monitors ORDER BY sort_order, created_at, name');
  return rows.map(mapMonitor);
}

export async function getMonitor(db: Queryable, id: string): Promise<MonitorRow | null> {
  const { rows } = await db.query('SELECT * FROM monitors WHERE id = $1', [id]);
  return rows[0] ? mapMonitor(rows[0]) : null;
}

const UPDATABLE_COLUMNS: Record<string, string> = {
  name: 'name',
  description: 'description',
  intervalSeconds: 'interval_seconds',
  timeoutMs: 'timeout_ms',
  failureThreshold: 'failure_threshold',
  recoveryThreshold: 'recovery_threshold',
  enabled: 'enabled',
  isPublic: 'is_public',
  config: 'config',
};

/** Builds the SET clause from the fields that are present. Column names come from the table above, never from input. */
export async function updateMonitor(db: Queryable, id: string, patch: UpdateMonitor): Promise<MonitorRow | null> {
  const sets: string[] = [];
  const values: unknown[] = [id];
  for (const [key, column] of Object.entries(UPDATABLE_COLUMNS)) {
    const value = (patch as Record<string, unknown>)[key];
    if (value === undefined) continue;
    values.push(key === 'config' ? JSON.stringify(value) : value);
    sets.push(`${column} = $${values.length}`);
  }
  if (sets.length === 0) return getMonitor(db, id);

  // Resuming or re-timing a monitor should take effect now, not after the old schedule.
  if (patch.enabled === true || patch.intervalSeconds !== undefined) sets.push('next_run_at = now()');
  sets.push('updated_at = now()');

  const { rows } = await db.query(`UPDATE monitors SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, values);
  return rows[0] ? mapMonitor(rows[0]) : null;
}

export async function deleteMonitor(db: Queryable, id: string): Promise<boolean> {
  const { rows } = await db.query('DELETE FROM monitors WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

/** Makes a monitor due right now ("check now"). Returns false if it does not exist. */
export async function scheduleNow(db: Queryable, id: string): Promise<boolean> {
  const { rows } = await db.query('UPDATE monitors SET next_run_at = now() WHERE id = $1 AND enabled RETURNING id', [id]);
  return rows.length > 0;
}

export function toMonitorView(row: MonitorRow): MonitorView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    config: row.config,
    intervalSeconds: row.intervalSeconds,
    timeoutMs: row.timeoutMs,
    failureThreshold: row.failureThreshold,
    recoveryThreshold: row.recoveryThreshold,
    enabled: row.enabled,
    isPublic: row.isPublic,
    status: row.status,
    failStreak: row.failStreak,
    successStreak: row.successStreak,
    statusSince: row.statusSince?.toISOString() ?? null,
    lastCheckedAt: row.lastObservedAt?.toISOString() ?? null,
    lastLatencyMs: row.lastLatencyMs,
    lastError: row.lastError,
    nextRunAt: row.nextRunAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}
