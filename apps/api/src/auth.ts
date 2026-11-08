import { verifyApiKey, type Pool } from '@faro/db';
import type { FastifyReply, FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by requireApiKey: which key made this request. */
    apiKey?: { id: string; name: string };
  }
}

/** `Authorization: Bearer <key>` (preferred) or `X-API-Key: <key>`. */
export function extractKey(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (header) {
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() === 'bearer' && token) return token;
  }
  const alternative = request.headers['x-api-key'];
  return typeof alternative === 'string' && alternative ? alternative : null;
}

/** preHandler for every write endpoint. Keys are compared by hash; plaintext keys are never stored or logged. */
export function requireApiKey(pool: Pool) {
  return async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const key = extractKey(request);
    const identity = key ? await verifyApiKey(pool, key) : null;
    if (!identity) {
      reply.header('www-authenticate', 'Bearer realm="faro"');
      await reply.code(401).send({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'A valid API key is required. Send it as "Authorization: Bearer <key>".',
      });
      return;
    }
    request.apiKey = identity;
  };
}
