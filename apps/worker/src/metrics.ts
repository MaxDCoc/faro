import { outboxStats, queueStats, type OutboxStats, type Pool, type QueueStats } from '@faro/db';
import http from 'node:http';
import client from 'prom-client';

export type Metrics = ReturnType<typeof createMetrics>;

/**
 * Prometheus metrics for the worker. The two numbers worth alerting on:
 *   faro_queue_lag_seconds       how long the oldest due check has been waiting for a worker
 *   faro_check_duration_seconds  how long checks take (histogram, so you can compute p95/p99)
 */
export function createMetrics(pool: Pool) {
  const registry = new client.Registry();
  client.collectDefaultMetrics({ register: registry });

  const checkDuration = new client.Histogram({
    name: 'faro_check_duration_seconds',
    help: 'Duration of monitor checks, by kind and outcome',
    labelNames: ['kind', 'outcome'] as const,
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  });
  const checksTotal = new client.Counter({
    name: 'faro_checks_total',
    help: 'Finished check attempts. result=retry means the failure was retried, lost means the lease had expired.',
    labelNames: ['kind', 'outcome', 'result'] as const,
    registers: [registry],
  });
  const inflight = new client.Gauge({
    name: 'faro_checks_inflight',
    help: 'Checks running right now in this worker',
    registers: [registry],
  });
  const deliveries = new client.Counter({
    name: 'faro_webhook_deliveries_total',
    help: 'Webhook delivery attempts by result (ok, retry, dead)',
    labelNames: ['result'] as const,
    registers: [registry],
  });

  // One query per scrape, shared by the gauges below.
  let cached: { at: number; queue: QueueStats; outbox: OutboxStats } | null = null;
  const stats = async () => {
    if (!cached || Date.now() - cached.at > 1000) {
      const [queue, outbox] = await Promise.all([queueStats(pool), outboxStats(pool)]);
      cached = { at: Date.now(), queue, outbox };
    }
    return cached;
  };

  const gauge = (name: string, help: string, read: (s: Awaited<ReturnType<typeof stats>>) => number) =>
    new client.Gauge({
      name,
      help,
      registers: [registry],
      async collect() {
        this.set(read(await stats()));
      },
    });

  gauge('faro_queue_lag_seconds', 'Age of the oldest due check that no worker has claimed yet', (s) => s.queue.lagSeconds);
  gauge('faro_queue_depth', 'Checks that are due and waiting for a worker', (s) => s.queue.depth);
  gauge('faro_queue_running', 'Checks currently leased by a worker', (s) => s.queue.running);
  gauge('faro_outbox_pending', 'Webhook deliveries waiting to be sent', (s) => s.outbox.pending);
  gauge('faro_outbox_dead', 'Webhook deliveries that gave up', (s) => s.outbox.dead);

  return { registry, checkDuration, checksTotal, inflight, deliveries };
}

/** Tiny HTTP server: GET /metrics and GET /healthz. Returns a function that closes it. */
export function serveMetrics(metrics: Metrics, pool: Pool, port: number): Promise<{ close(): Promise<void>; port: number }> {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === '/metrics') {
        res.writeHead(200, { 'content-type': metrics.registry.contentType });
        res.end(await metrics.registry.metrics());
      } else if (req.url === '/healthz') {
        await pool.query('SELECT 1');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"status":"ok"}');
      } else {
        res.writeHead(404).end();
      }
    } catch {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end('{"status":"unavailable"}');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address ? address.port : port,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
