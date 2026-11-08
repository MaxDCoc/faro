import { z } from 'zod';

/** "true"/"1" are on, everything else (including unset) is off. */
const flag = z
  .string()
  .optional()
  .transform((value) => value === 'true' || value === '1');

const schema = z.object({
  PORT: z.coerce.number().int().min(0).default(8787),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().default('postgres://faro:faro@localhost:5433/faro'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Comma-separated browser origins allowed to call the API. Leave unset when the web app is served from the same origin. */
  CORS_ORIGIN: z.string().optional(),
  FARO_STATUS_TITLE: z.string().default('Faro Status'),
  FARO_DEMO_NOTICE: z.string().optional(),
  /** Seed four demo monitors and 90 days of synthetic history when the database is empty. */
  FARO_SEED_DEMO: flag,
  /** Expose /demo/status/:code, which the demo "failing" monitor points at. */
  FARO_DEMO_ENDPOINTS: flag,
  /** An admin key to create on startup (demo convenience; use `npm run create-key` for real keys). */
  FARO_BOOTSTRAP_API_KEY: z.string().min(16).optional(),
  FARO_SEED_API_BASE: z.string().default('http://localhost:8787'),
  FARO_SEED_WEB_BASE: z.string().default('http://localhost:5180'),
  FARO_SEED_PG_HOST: z.string().default('localhost'),
  FARO_SEED_PG_PORT: z.coerce.number().int().default(5433),
});

export type ApiConfig = {
  port: number;
  host: string;
  databaseUrl: string;
  logLevel: string;
  corsOrigin: string | null;
  statusTitle: string;
  demoNotice: string | null;
  seedDemo: boolean;
  demoEndpoints: boolean;
  bootstrapApiKey: string | null;
  seed: { apiBase: string; webBase: string; pgHost: string; pgPort: number };
};

export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  const parsed = schema.parse(env);
  return {
    port: parsed.PORT,
    host: parsed.HOST,
    databaseUrl: parsed.DATABASE_URL,
    logLevel: parsed.LOG_LEVEL,
    corsOrigin: parsed.CORS_ORIGIN ?? null,
    statusTitle: parsed.FARO_STATUS_TITLE,
    demoNotice: parsed.FARO_DEMO_NOTICE ?? null,
    seedDemo: parsed.FARO_SEED_DEMO,
    demoEndpoints: parsed.FARO_DEMO_ENDPOINTS,
    bootstrapApiKey: parsed.FARO_BOOTSTRAP_API_KEY ?? null,
    seed: {
      apiBase: parsed.FARO_SEED_API_BASE,
      webBase: parsed.FARO_SEED_WEB_BASE,
      pgHost: parsed.FARO_SEED_PG_HOST,
      pgPort: parsed.FARO_SEED_PG_PORT,
    },
  };
}
