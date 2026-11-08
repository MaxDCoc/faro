import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RouteDeps } from '../app';

export const opsRoutes: FastifyPluginAsync<RouteDeps> = async (instance, deps) => {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/healthz',
    {
      schema: {
        tags: ['ops'],
        summary: 'Liveness and database check',
        response: {
          200: z.object({ status: z.literal('ok'), database: z.literal('up'), time: z.string() }),
          503: z.object({ status: z.literal('degraded'), database: z.literal('down') }),
        },
      },
    },
    async (_request, reply) => {
      try {
        await deps.pool.query('SELECT 1');
        return { status: 'ok' as const, database: 'up' as const, time: new Date().toISOString() };
      } catch {
        return reply.code(503).send({ status: 'degraded', database: 'down' });
      }
    },
  );

  app.get(
    '/metrics',
    { schema: { tags: ['ops'], summary: 'Prometheus metrics (text exposition format)' } },
    async (_request, reply) => {
      reply.header('content-type', deps.metrics.registry.contentType);
      return deps.metrics.registry.metrics();
    },
  );

  if (deps.config.demoEndpoints) {
    app.get(
      '/demo/status/:code',
      {
        schema: {
          tags: ['demo'],
          summary: 'Answers with the status code you ask for (demo mode only)',
          params: z.object({ code: z.coerce.number().int().min(200).max(599) }),
        },
      },
      async (request, reply) => reply.code(request.params.code).send({ demo: true, status: request.params.code }),
    );
  }
};
