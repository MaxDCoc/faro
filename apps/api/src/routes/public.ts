import { statusPageSchema } from '@faro/core';
import { getStatusPage } from '@faro/db';
import type { FastifyPluginAsync } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { RouteDeps } from '../app';

/** Everything here is public: no API key, and nothing that reveals what a monitor actually points at. */
export const publicRoutes: FastifyPluginAsync<RouteDeps> = async (instance, deps) => {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/api/status',
    {
      schema: {
        tags: ['public'],
        summary: 'Everything the status page shows',
        description:
          'Current state per monitor, 90 daily uptime buckets (UTC), the latest latency samples and recent incidents. Monitor targets (URLs, hosts) are never included.',
        response: { 200: statusPageSchema },
      },
    },
    async (_request, reply) => {
      reply.header('cache-control', 'public, max-age=2, stale-while-revalidate=10');
      return getStatusPage(deps.pool, { title: deps.config.statusTitle, demoNotice: deps.config.demoNotice });
    },
  );

  app.get(
    '/api/events',
    {
      schema: {
        tags: ['public'],
        summary: 'Live updates (Server-Sent Events)',
        description:
          'A text/event-stream. Events: `hello` (on connect), `check` (a check was recorded) and `incident` (one opened or resolved). The browser EventSource API reconnects by itself.',
      },
    },
    (request, reply) => {
      // We write to the raw socket ourselves; Fastify must not touch the response any more.
      reply.hijack();
      const response = reply.raw;
      response.writeHead(200, {
        ...(reply.getHeaders() as OutgoingHttpHeaders), // keeps CORS headers added by @fastify/cors
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no', // tell nginx not to buffer this stream
      });
      response.write(`retry: 3000\n\nevent: hello\ndata: ${JSON.stringify({ now: new Date().toISOString() })}\n\n`);
      const remove = deps.hub.add(response);
      request.raw.on('close', remove);
    },
  );
};
