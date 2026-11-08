import { createPool, migrate } from '@faro/db';
import { loadConfig } from './config';
import { startWorker } from './loops';
import { createLogger } from './logger';
import { createMetrics, serveMetrics } from './metrics';

const config = loadConfig();
const log = createLogger(config.logLevel, config.workerId);
const pool = createPool(config.databaseUrl, { max: config.concurrency + 5, applicationName: 'faro-worker' });

async function waitForDatabase(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      if (attempt >= 30) throw error;
      log.warn({ attempt }, 'database not ready yet, retrying in 2 s');
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await waitForDatabase();
// The API runs the same migrations on startup; an advisory lock makes them take turns.
const migrations = await migrate(pool, undefined, (message) => log.info(message));
log.info({ applied: migrations.applied.length }, 'database ready');

const metrics = createMetrics(pool);
const server = await serveMetrics(metrics, pool, config.metricsPort);
const worker = startWorker({ pool, config, log, metrics });
log.info(
  { concurrency: config.concurrency, maxAttempts: config.checkMaxAttempts, metricsPort: server.port },
  'worker started',
);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'shutting down: finishing the checks in flight');
  await worker.stop();
  await server.close();
  await pool.end();
  log.info('bye');
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
