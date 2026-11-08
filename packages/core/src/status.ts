import type { DisplayStatus, HealthStatus, OverallStatus } from './types';

/** A monitor that is failing but has not crossed the incident threshold yet is "degraded". */
export function displayStatus(health: { status: HealthStatus; failStreak: number }): DisplayStatus {
  if (health.status === 'down') return 'down';
  if (health.status === 'unknown') return 'unknown';
  return health.failStreak > 0 ? 'degraded' : 'operational';
}

/** Monitors that have never been checked do not drag the headline down. */
export function overallStatus(statuses: DisplayStatus[]): OverallStatus {
  const known = statuses.filter((status) => status !== 'unknown');
  if (known.length === 0) return 'unknown';
  const down = known.filter((status) => status === 'down').length;
  if (down === known.length) return 'major_outage';
  if (down > 0) return 'partial_outage';
  if (known.some((status) => status === 'degraded')) return 'degraded';
  return 'operational';
}
