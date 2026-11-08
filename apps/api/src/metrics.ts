import { queueStats, type Pool } from '@faro/db';
import client from 'prom-client';
import type { SseHub } from './sse';

export type ApiMetrics = ReturnType<typeof createApiMetrics>;

/** Prometheus metrics served at GET /metrics. The check-duration histogram lives in the worker's /metrics. */
export function createApiMetrics(deps: { pool: Pool; hub: SseHub }) {
  const registry = new client.Registry();
  client.collectDefaultMetrics({ register: registry });

  const httpDuration = new client.Histogram({
    name: 'faro_http_request_duration_seconds',
    help: 'HTTP request duration by method, route and status',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [registry],
  });

  new client.Gauge({
    name: 'faro_sse_clients',
    help: 'Browsers currently connected to the live event stream',
    registers: [registry],
    collect() {
      this.set(deps.hub.size);
    },
  });

  new client.Gauge({
    name: 'faro_queue_lag_seconds',
    help: 'Age of the oldest due check that no worker has claimed yet',
    registers: [registry],
    async collect() {
      this.set((await queueStats(deps.pool)).lagSeconds);
    },
  });

  new client.Gauge({
    name: 'faro_monitors',
    help: 'Monitors by state-machine status',
    labelNames: ['status'] as const,
    registers: [registry],
    async collect() {
      const { rows } = await deps.pool.query('SELECT status, count(*)::int AS n FROM monitors WHERE enabled GROUP BY status');
      this.reset();
      for (const row of rows) this.set({ status: row.status }, row.n);
    },
  });

  return { registry, httpDuration };
}
