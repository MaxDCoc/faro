import type { Pool } from '@faro/db';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { ApiConfig } from './config';
import { createApiMetrics, type ApiMetrics } from './metrics';
import { adminRoutes } from './routes/admin';
import { opsRoutes } from './routes/ops';
import { publicRoutes } from './routes/public';
import type { SseHub } from './sse';

export type AppDeps = {
  pool: Pool;
  config: ApiConfig;
  hub: SseHub;
  /** `false` silences logs (tests). Default: structured JSON logs at config.logLevel. */
  logger?: false;
};

export type RouteDeps = {
  pool: Pool;
  config: ApiConfig;
  hub: SseHub;
  metrics: ApiMetrics;
};

/** Builds the Fastify app without listening, so tests can call it with app.inject(). */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { pool, config, hub } = deps;

  const app = Fastify({
    logger:
      deps.logger === false
        ? false
        : {
            level: config.logLevel,
            // never write credentials to the logs
            redact: ['req.headers.authorization', 'req.headers["x-api-key"]'],
          },
    trustProxy: true,
  });

  // zod is the single source of truth: it validates requests, serialises responses and feeds OpenAPI.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const metrics = createApiMetrics({ pool, hub });
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions?.url ?? 'unmatched';
    metrics.httpDuration.observe(
      { method: request.method, route, status: String(reply.statusCode) },
      reply.elapsedTime / 1000,
    );
  });

  await app.register(cors, {
    origin: config.corsOrigin ? config.corsOrigin.split(',').map((origin) => origin.trim()) : false,
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Faro API',
        version: '0.1.0',
        description:
          'Open-source uptime monitor. Public endpoints feed the status page; everything under /api/admin needs an API key.',
      },
      tags: [
        { name: 'public', description: 'No authentication' },
        { name: 'monitors', description: 'Admin: what we check' },
        { name: 'webhooks', description: 'Admin: where incident notifications go' },
        { name: 'keys', description: 'Admin: API keys' },
        { name: 'ops', description: 'Health and metrics' },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description: 'An API key, created with `npm run create-key` or POST /api/admin/keys',
          },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  const routeDeps: RouteDeps = { pool, config, hub, metrics };
  await app.register(publicRoutes, routeDeps);
  await app.register(opsRoutes, routeDeps);
  await app.register(adminRoutes, { ...routeDeps, prefix: '/api/admin' });

  return app;
}
