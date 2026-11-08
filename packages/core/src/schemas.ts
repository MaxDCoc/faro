import { z } from 'zod';

/** Only http(s) targets: no file:, javascript: or ftp: URLs ever reach the checker or the webhook sender. */
const httpUrl = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http(s) URL' },
  );

// ---------------------------------------------------------------- monitors

export const httpConfigSchema = z
  .object({
    url: httpUrl,
    method: z.enum(['GET', 'HEAD', 'POST']).default('GET'),
    expectedStatusMin: z.number().int().min(100).max(599).default(200),
    expectedStatusMax: z.number().int().min(100).max(599).default(299),
    /** Optional text that must appear in the response body. */
    keyword: z.string().min(1).max(200).optional(),
  })
  .refine((config) => config.expectedStatusMin <= config.expectedStatusMax, {
    message: 'expectedStatusMin must be <= expectedStatusMax',
    path: ['expectedStatusMin'],
  });

export const tcpConfigSchema = z.object({
  host: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._:-]{1,253}$/, 'Invalid host'),
  port: z.number().int().min(1).max(65535),
});

export type HttpConfig = z.infer<typeof httpConfigSchema>;
export type TcpConfig = z.infer<typeof tcpConfigSchema>;

const name = z.string().trim().min(1).max(80);
const description = z.string().trim().max(200);
const intervalSeconds = z.number().int().min(10).max(86_400);
const timeoutMs = z.number().int().min(500).max(30_000);
const threshold = z.number().int().min(1).max(10);

export const createMonitorSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('http'),
      name,
      description: description.optional(),
      intervalSeconds: intervalSeconds.default(60),
      timeoutMs: timeoutMs.default(10_000),
      failureThreshold: threshold.default(3),
      recoveryThreshold: threshold.default(2),
      enabled: z.boolean().default(true),
      isPublic: z.boolean().default(true),
      config: httpConfigSchema,
    }),
    z.object({
      kind: z.literal('tcp'),
      name,
      description: description.optional(),
      intervalSeconds: intervalSeconds.default(60),
      timeoutMs: timeoutMs.default(10_000),
      failureThreshold: threshold.default(3),
      recoveryThreshold: threshold.default(2),
      enabled: z.boolean().default(true),
      isPublic: z.boolean().default(true),
      config: tcpConfigSchema,
    }),
  ])
  .refine((monitor) => monitor.timeoutMs <= monitor.intervalSeconds * 1000, {
    message: 'timeout must not exceed the interval',
    path: ['timeoutMs'],
  });

export type CreateMonitor = z.infer<typeof createMonitorSchema>;

/** PATCH body. `config` is validated against the monitor's kind by the API, because the kind never changes. */
export const updateMonitorSchema = z.object({
  name: name.optional(),
  description: description.nullable().optional(),
  intervalSeconds: intervalSeconds.optional(),
  timeoutMs: timeoutMs.optional(),
  failureThreshold: threshold.optional(),
  recoveryThreshold: threshold.optional(),
  enabled: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export type UpdateMonitor = z.infer<typeof updateMonitorSchema>;

// ---------------------------------------------------------------- webhooks and keys

export const webhookFormatSchema = z.enum(['slack', 'discord', 'generic']);

export const createWebhookSchema = z.object({
  name,
  url: httpUrl,
  format: webhookFormatSchema.default('generic'),
});

export const createApiKeySchema = z.object({ name });

// ---------------------------------------------------------------- responses (shared with the web app)

export const displayStatusSchema = z.enum(['operational', 'degraded', 'down', 'unknown']);
export const overallStatusSchema = z.enum(['operational', 'degraded', 'partial_outage', 'major_outage', 'unknown']);

export const dayBucketSchema = z.object({
  day: z.string().describe('UTC day, YYYY-MM-DD'),
  total: z.number().int(),
  ok: z.number().int(),
});

export const recentCheckSchema = z.object({
  at: z.string(),
  ok: z.boolean(),
  latencyMs: z.number().nullable(),
});

export const publicMonitorSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(['http', 'tcp']),
  status: displayStatusSchema,
  since: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  latencyMs: z.number().nullable(),
  uptime90d: z.number().nullable(),
  days: z.array(dayBucketSchema),
  recent: z.array(recentCheckSchema).describe('Newest last'),
});

export const publicIncidentSchema = z.object({
  id: z.number().int(),
  monitorId: z.string(),
  monitorName: z.string(),
  openedAt: z.string(),
  resolvedAt: z.string().nullable(),
  cause: z.string().nullable(),
});

export const statusPageSchema = z.object({
  title: z.string(),
  generatedAt: z.string(),
  overall: overallStatusSchema,
  demoNotice: z.string().nullable(),
  monitors: z.array(publicMonitorSchema),
  incidents: z.array(publicIncidentSchema).describe('Open incidents first, then the last 30 days'),
});

export type PublicMonitor = z.infer<typeof publicMonitorSchema>;
export type PublicIncident = z.infer<typeof publicIncidentSchema>;
export type StatusPage = z.infer<typeof statusPageSchema>;

/** What the admin endpoints return for one monitor. */
export const monitorViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(['http', 'tcp']),
  config: z.record(z.string(), z.unknown()),
  intervalSeconds: z.number().int(),
  timeoutMs: z.number().int(),
  failureThreshold: z.number().int(),
  recoveryThreshold: z.number().int(),
  enabled: z.boolean(),
  isPublic: z.boolean(),
  status: z.enum(['unknown', 'up', 'down']),
  failStreak: z.number().int(),
  successStreak: z.number().int(),
  statusSince: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  lastLatencyMs: z.number().nullable(),
  lastError: z.string().nullable(),
  nextRunAt: z.string(),
  createdAt: z.string(),
});

export const webhookViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  format: webhookFormatSchema,
  enabled: z.boolean(),
  createdAt: z.string(),
});

export const apiKeyViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});

export type MonitorView = z.infer<typeof monitorViewSchema>;
export type WebhookView = z.infer<typeof webhookViewSchema>;
export type ApiKeyView = z.infer<typeof apiKeyViewSchema>;
