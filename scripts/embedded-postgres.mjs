// A real PostgreSQL server installed from npm, for machines without Docker (or without disk space for it).
//
//   npm run db:embedded
//
// Same credentials and port as docker-compose.yml: postgres://faro:faro@localhost:5433/faro
// Data lives in .data/postgres (override with FARO_PG_DATA). Press Ctrl+C to stop it.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const port = Number(process.env.FARO_PG_PORT ?? 5433);
const databaseDir = resolve(process.env.FARO_PG_DATA ?? '.data/postgres');
const fresh = !existsSync(resolve(databaseDir, 'PG_VERSION'));

const pg = new EmbeddedPostgres({
  databaseDir,
  user: 'faro',
  password: 'faro',
  port,
  persistent: true,
  onLog: () => {},
  onError: (error) => console.error(String(error)),
});

if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('faro');

console.log(`PostgreSQL is ready: postgres://faro:faro@localhost:${port}/faro`);
console.log(`Data directory: ${databaseDir}`);
console.log('Press Ctrl+C to stop.');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await pg.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
