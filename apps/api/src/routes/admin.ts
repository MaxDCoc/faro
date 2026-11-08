import {
  apiKeyViewSchema,
  createApiKeySchema,
  createMonitorSchema,
  createWebhookSchema,
  httpConfigSchema,
  monitorViewSchema,
  tcpConfigSchema,
  updateMonitorSchema,
  webhookViewSchema,
} from '@faro/core';
import {
  createApiKey,
  createMonitor,
  createWebhook,
  deleteMonitor,
  deleteWebhook,
  enqueueTestNotification,
  getMonitor,
  isUniqueViolation,
  listApiKeys,
  listMonitors,
  listOutbox,
  listWebhooks,
  revokeApiKey,
  scheduleNow,
  toMonitorView,
  updateMonitor,
} from '@faro/db';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RouteDeps } from '../app';
import { requireApiKey } from '../auth';

const idParams = z.object({ id: z.string().uuid() });

const STATUS_TEXT: Record<number, string> = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict' };

/** Same shape as Fastify's own errors, so clients handle one error format. */
function problem(
  reply: { code(statusCode: number): { send(payload: unknown): unknown } },
  statusCode: number,
  message: string,
): undefined {
  reply.code(statusCode).send({ statusCode, error: STATUS_TEXT[statusCode] ?? 'Error', message });
  return undefined;
}

const resultSchema = z.object({
  id: z.number().int(),
  attempt: z.number().int(),
  checkedAt: z.string(),
  ok: z.boolean(),
  latencyMs: z.number().nullable(),
  statusCode: z.number().nullable(),
  error: z.string().nullable(),
  counted: z.boolean().describe('false for attempts that were retried and therefore did not count'),
});

const deliverySchema = z.object({
  id: z.number().int(),
  event: z.string(),
  endpoint: z.string(),
  status: z.enum(['pending', 'delivered', 'dead']),
  attempts: z.number().int(),
  nextAttemptAt: z.string(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  deliveredAt: z.string().nullable(),
});

/** Every route below needs an API key. */
export const adminRoutes: FastifyPluginAsync<RouteDeps> = async (instance, deps) => {
  const { pool } = deps;
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.addHook('onRoute', (route) => {
    route.schema = { ...route.schema, security: [{ bearerAuth: [] }] };
  });
  app.addHook('preHandler', requireApiKey(pool));

  // ---------------------------------------------------------------- monitors

  app.get(
    '/monitors',
    { schema: { tags: ['monitors'], summary: 'List monitors', response: { 200: z.array(monitorViewSchema) } } },
    async () => (await listMonitors(pool)).map(toMonitorView),
  );

  app.post(
    '/monitors',
    {
      schema: {
        tags: ['monitors'],
        summary: 'Create a monitor',
        description: 'HTTP(S) checks take a URL, method, expected status range and optional keyword. TCP checks take a host and port.',
        body: createMonitorSchema,
        response: { 201: monitorViewSchema },
      },
    },
    async (request, reply) => {
      try {
        const row = await createMonitor(pool, request.body);
        return reply.code(201).send(toMonitorView(row));
      } catch (error) {
        if (isUniqueViolation(error)) return problem(reply, 409, 'A monitor with that name already exists');
        throw error;
      }
    },
  );

  app.get(
    '/monitors/:id',
    { schema: { tags: ['monitors'], summary: 'Get one monitor', params: idParams, response: { 200: monitorViewSchema } } },
    async (request, reply) => {
      const row = await getMonitor(pool, request.params.id);
      return row ? toMonitorView(row) : problem(reply, 404, 'Monitor not found');
    },
  );

  app.patch(
    '/monitors/:id',
    {
      schema: {
        tags: ['monitors'],
        summary: 'Update a monitor (send only the fields that change)',
        description: '`config` fields are merged into the existing config and validated for the monitor kind.',
        params: idParams,
        body: updateMonitorSchema,
        response: { 200: monitorViewSchema },
      },
    },
    async (request, reply) => {
      const existing = await getMonitor(pool, request.params.id);
      if (!existing) return problem(reply, 404, 'Monitor not found');

      const patch = { ...request.body };
      if (patch.config) {
        const merged = { ...existing.config, ...patch.config };
        const parsed = (existing.kind === 'http' ? httpConfigSchema : tcpConfigSchema).safeParse(merged);
        if (!parsed.success) {
          return problem(reply, 400, parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
        }
        patch.config = parsed.data;
      }
      const interval = patch.intervalSeconds ?? existing.intervalSeconds;
      const timeout = patch.timeoutMs ?? existing.timeoutMs;
      if (timeout > interval * 1000) return problem(reply, 400, 'timeout must not exceed the interval');

      try {
        const row = await updateMonitor(pool, request.params.id, patch);
        return row ? toMonitorView(row) : problem(reply, 404, 'Monitor not found');
      } catch (error) {
        if (isUniqueViolation(error)) return problem(reply, 409, 'A monitor with that name already exists');
        throw error;
      }
    },
  );

  app.delete(
    '/monitors/:id',
    { schema: { tags: ['monitors'], summary: 'Delete a monitor and its history', params: idParams } },
    async (request, reply) => {
      const deleted = await deleteMonitor(pool, request.params.id);
      return deleted ? reply.code(204).send() : problem(reply, 404, 'Monitor not found');
    },
  );

  app.post(
    '/monitors/:id/check',
    { schema: { tags: ['monitors'], summary: 'Run a check as soon as a worker is free', params: idParams } },
    async (request, reply) => {
      const scheduled = await scheduleNow(pool, request.params.id);
      return scheduled ? reply.code(202).send({ scheduled: true }) : problem(reply, 404, 'Monitor not found or paused');
    },
  );

  app.get(
    '/monitors/:id/results',
    {
      schema: {
        tags: ['monitors'],
        summary: 'Recent check results (every attempt, newest first)',
        params: idParams,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) }),
        response: { 200: z.array(resultSchema) },
      },
    },
    async (request) => {
      const { rows } = await pool.query(
        `SELECT id, attempt, checked_at, ok, latency_ms, status_code, error, counted
           FROM check_results WHERE monitor_id = $1 ORDER BY checked_at DESC, id DESC LIMIT $2`,
        [request.params.id, request.query.limit],
      );
      return rows.map((row) => ({
        id: row.id,
        attempt: row.attempt,
        checkedAt: row.checked_at.toISOString(),
        ok: row.ok,
        latencyMs: row.latency_ms,
        statusCode: row.status_code,
        error: row.error,
        counted: row.counted,
      }));
    },
  );

  // ---------------------------------------------------------------- webhooks

  app.get(
    '/webhooks',
    { schema: { tags: ['webhooks'], summary: 'List webhook endpoints', response: { 200: z.array(webhookViewSchema) } } },
    async () => listWebhooks(pool),
  );

  app.post(
    '/webhooks',
    {
      schema: {
        tags: ['webhooks'],
        summary: 'Add a Slack, Discord or generic webhook',
        description: 'Incidents opening and resolving are delivered to every enabled webhook, at least once, with an `Idempotency-Key` header.',
        body: createWebhookSchema,
        response: { 201: webhookViewSchema },
      },
    },
    async (request, reply) => reply.code(201).send(await createWebhook(pool, request.body)),
  );

  app.delete(
    '/webhooks/:id',
    { schema: { tags: ['webhooks'], summary: 'Remove a webhook endpoint', params: idParams } },
    async (request, reply) =>
      (await deleteWebhook(pool, request.params.id)) ? reply.code(204).send() : problem(reply, 404, 'Webhook not found'),
  );

  app.post(
    '/webhooks/:id/test',
    { schema: { tags: ['webhooks'], summary: 'Queue a harmless test notification', params: idParams } },
    async (request, reply) =>
      (await enqueueTestNotification(pool, request.params.id))
        ? reply.code(202).send({ queued: true })
        : problem(reply, 404, 'Webhook not found'),
  );

  app.get(
    '/deliveries',
    {
      schema: {
        tags: ['webhooks'],
        summary: 'Recent webhook deliveries and their state',
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
        response: { 200: z.array(deliverySchema) },
      },
    },
    async (request) =>
      (await listOutbox(pool, request.query.limit)).map((row) => ({
        id: row.id,
        event: row.event_type,
        endpoint: row.endpoint_name,
        status: row.status,
        attempts: row.attempts,
        nextAttemptAt: row.next_attempt_at.toISOString(),
        lastError: row.last_error,
        createdAt: row.created_at.toISOString(),
        deliveredAt: row.delivered_at ? row.delivered_at.toISOString() : null,
      })),
  );

  // ---------------------------------------------------------------- API keys

  app.get(
    '/keys',
    { schema: { tags: ['keys'], summary: 'List API keys (never the secret)', response: { 200: z.array(apiKeyViewSchema) } } },
    async () => listApiKeys(pool),
  );

  app.post(
    '/keys',
    {
      schema: {
        tags: ['keys'],
        summary: 'Create an API key',
        description: 'The secret is returned once, in `key`. Only its SHA-256 hash is stored.',
        body: createApiKeySchema,
        response: { 201: apiKeyViewSchema.extend({ key: z.string() }) },
      },
    },
    async (request, reply) => {
      const { key, view } = await createApiKey(pool, request.body.name);
      return reply.code(201).send({ ...view, key });
    },
  );

  app.delete(
    '/keys/:id',
    { schema: { tags: ['keys'], summary: 'Revoke an API key', params: idParams } },
    async (request, reply) =>
      (await revokeApiKey(pool, request.params.id)) ? reply.code(204).send() : problem(reply, 404, 'Key not found or already revoked'),
  );
};
