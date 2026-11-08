import { createPool, ensureApiKey, listenForEvents, migrate, seedDemo } from '@faro/db';
import { buildApp } from './app';
import { loadConfig } from './config';
import { SseHub } from './sse';

const config = loadConfig();
const pool = createPool(config.databaseUrl, { applicationName: 'faro-api' });
const hub = new SseHub();
const app = await buildApp({ pool, config, hub });
const log = app.log;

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
const migrations = await migrate(pool, undefined, (message) => log.info(message));
log.info({ applied: migrations.applied.length }, 'database ready');

if (config.seedDemo) {
  const result = await seedDemo(pool, {
    apiBase: config.seed.apiBase,
    webBase: config.seed.webBase,
    pgHost: config.seed.pgHost,
    pgPort: config.seed.pgPort,
    bootstrapKey: config.bootstrapApiKey ?? undefined,
  });
  log.info({ seeded: result.seeded }, result.seeded ? 'demo data created' : 'demo data already present');
} else if (config.bootstrapApiKey) {
  await ensureApiKey(pool, 'bootstrap key', config.bootstrapApiKey);
}

// Workers write to Postgres; Postgres NOTIFY tells every API instance; the hub tells every browser.
const listener = listenForEvents(config.databaseUrl, (event) => hub.publish(event), {
  info: (message) => log.info(message),
  warn: (message) => log.warn(message),
});

await app.listen({ port: config.port, host: config.host });

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'shutting down');
  hub.closeAll(); // otherwise open event streams would keep app.close() waiting
  await listener.close();
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
