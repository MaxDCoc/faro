import { createApiKey } from '../admin';
import { migrate } from '../migrate';
import { createPool } from '../pool';

// Usage: npm run create-key -- "my laptop"
const name = process.argv.slice(2).join(' ').trim() || 'cli key';
const pool = createPool(undefined, { max: 2, applicationName: 'faro-create-key' });
try {
  await migrate(pool);
  const { key, view } = await createApiKey(pool, name);
  console.log(`Created API key "${view.name}" (${view.prefix}...).`);
  console.log('Copy it now, it is not stored and cannot be shown again:\n');
  console.log(`  ${key}\n`);
} finally {
  await pool.end();
}
