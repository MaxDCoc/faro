import { migrate } from '../migrate';
import { createPool } from '../pool';

const pool = createPool(undefined, { max: 2, applicationName: 'faro-migrate' });
try {
  const result = await migrate(pool, undefined, (message) => console.log(message));
  console.log(`migrations: ${result.applied.length} applied, ${result.skipped.length} already up to date`);
} finally {
  await pool.end();
}
