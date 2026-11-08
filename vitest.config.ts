import { defineConfig } from 'vitest/config';

// One config for the whole monorepo. Integration tests create a throwaway Postgres
// database per test file (see packages/db/src/testing.ts), so files can run in parallel.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
