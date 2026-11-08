import { createApiKey } from '@faro/db';
import { createTestDb, type TestDb } from '@faro/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { SseHub } from '../src/sse';

describe('HTTP API', () => {
  let db: TestDb;
  let app: FastifyInstance;
  let auth: { authorization: string };

  beforeAll(async () => {
    db = await createTestDb();
    const config = loadConfig({
      DATABASE_URL: db.url,
      LOG_LEVEL: 'silent',
      FARO_STATUS_TITLE: 'Test status',
      FARO_DEMO_ENDPOINTS: 'true',
    });
    app = await buildApp({ pool: db.pool, config, hub: new SseHub(60_000), logger: false });
    await app.ready();
    const { key } = await createApiKey(db.pool, 'tests');
    auth = { authorization: `Bearer ${key}` };
  });

  afterAll(async () => {
    await app.close();
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query('TRUNCATE monitors, webhook_endpoints RESTART IDENTITY CASCADE');
  });

  const httpMonitor = (overrides: Record<string, unknown> = {}) => ({
    kind: 'http',
    name: 'Marketing site',
    config: { url: 'https://example.com/health' },
    ...overrides,
  });
  const create = (body: Record<string, unknown> = httpMonitor()) =>
    app.inject({ method: 'POST', url: '/api/admin/monitors', headers: auth, payload: body });

  describe('health, metrics and docs', () => {
    it('answers /healthz and checks the database', async () => {
      const response = await app.inject({ url: '/healthz' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'ok', database: 'up' });
    });

    it('exposes Prometheus metrics, including queue lag and request latency', async () => {
      await app.inject({ url: '/healthz' });
      const response = await app.inject({ url: '/metrics' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/plain');
      expect(response.body).toContain('faro_queue_lag_seconds');
      expect(response.body).toContain('faro_http_request_duration_seconds_bucket');
      expect(response.body).toContain('faro_sse_clients');
    });

    it('publishes an OpenAPI document that marks admin routes as needing the bearer key', async () => {
      const response = await app.inject({ url: '/docs/json' });
      expect(response.statusCode).toBe(200);
      const doc = response.json();
      expect(doc.info.title).toBe('Faro API');
      expect(doc.paths['/api/status']).toBeDefined();
      expect(doc.paths['/api/admin/monitors'].post.security).toEqual([{ bearerAuth: [] }]);
      expect(doc.components.securitySchemes.bearerAuth.scheme).toBe('bearer');
    });

    it('serves the demo status endpoint only when enabled', async () => {
      expect((await app.inject({ url: '/demo/status/503' })).statusCode).toBe(503);
      expect((await app.inject({ url: '/demo/status/200' })).statusCode).toBe(200);
    });
  });

  describe('authentication', () => {
    it('rejects admin requests without a key', async () => {
      const response = await app.inject({ url: '/api/admin/monitors' });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toContain('Bearer');
    });

    it('rejects a wrong key and a revoked key', async () => {
      const wrong = await app.inject({ url: '/api/admin/monitors', headers: { authorization: 'Bearer faro_nope' } });
      expect(wrong.statusCode).toBe(401);

      const created = await app.inject({ method: 'POST', url: '/api/admin/keys', headers: auth, payload: { name: 'temp' } });
      const { id, key } = created.json();
      expect((await app.inject({ url: '/api/admin/monitors', headers: { authorization: `Bearer ${key}` } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'DELETE', url: `/api/admin/keys/${id}`, headers: auth })).statusCode).toBe(204);
      expect((await app.inject({ url: '/api/admin/monitors', headers: { authorization: `Bearer ${key}` } })).statusCode).toBe(401);
    });

    it('also accepts the key in X-API-Key', async () => {
      const response = await app.inject({ url: '/api/admin/monitors', headers: { 'x-api-key': auth.authorization.slice(7) } });
      expect(response.statusCode).toBe(200);
    });

    it('shows a new API key once and never lists the secret', async () => {
      const created = await app.inject({ method: 'POST', url: '/api/admin/keys', headers: auth, payload: { name: 'ci' } });
      expect(created.statusCode).toBe(201);
      const { key } = created.json();
      expect(key).toMatch(/^faro_/);

      const listed = await app.inject({ url: '/api/admin/keys', headers: auth });
      expect(listed.body).not.toContain(key);
      expect(listed.json().map((item: { name: string }) => item.name)).toContain('ci');
    });
  });

  describe('monitors', () => {
    it('creates, reads, updates and deletes an HTTP monitor', async () => {
      const created = await create(httpMonitor({ intervalSeconds: 30, config: { url: 'https://example.com/health', keyword: 'ok' } }));
      expect(created.statusCode).toBe(201);
      const monitor = created.json();
      expect(monitor).toMatchObject({
        name: 'Marketing site',
        kind: 'http',
        intervalSeconds: 30,
        failureThreshold: 3,
        recoveryThreshold: 2,
        status: 'unknown',
        config: { url: 'https://example.com/health', method: 'GET', keyword: 'ok', expectedStatusMin: 200, expectedStatusMax: 299 },
      });

      const fetched = await app.inject({ url: `/api/admin/monitors/${monitor.id}`, headers: auth });
      expect(fetched.json().id).toBe(monitor.id);

      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/admin/monitors/${monitor.id}`,
        headers: auth,
        payload: { intervalSeconds: 60, config: { keyword: 'healthy' } },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({ intervalSeconds: 60, config: { url: 'https://example.com/health', keyword: 'healthy' } });

      expect((await app.inject({ method: 'DELETE', url: `/api/admin/monitors/${monitor.id}`, headers: auth })).statusCode).toBe(204);
      expect((await app.inject({ url: `/api/admin/monitors/${monitor.id}`, headers: auth })).statusCode).toBe(404);
    });

    it('creates a TCP monitor', async () => {
      const response = await create({ kind: 'tcp', name: 'Database', config: { host: 'db.internal', port: 5432 } });
      expect(response.statusCode).toBe(201);
      expect(response.json().config).toEqual({ host: 'db.internal', port: 5432 });
    });

    it('rejects invalid input with a readable 400', async () => {
      const response = await create(httpMonitor({ config: { url: 'ftp://example.com' } }));
      expect(response.statusCode).toBe(400);
      expect(response.body).toMatch(/http\(s\) URL/);
    });

    it('rejects a timeout longer than the interval, also on update', async () => {
      const created = (await create(httpMonitor({ intervalSeconds: 10, timeoutMs: 5000 }))).json();
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/admin/monitors/${created.id}`,
        headers: auth,
        payload: { timeoutMs: 20_000 },
      });
      expect(response.statusCode).toBe(400);
    });

    it('answers 409 for a duplicate name and 404 / 400 for bad ids', async () => {
      await create();
      expect((await create()).statusCode).toBe(409);
      expect((await app.inject({ url: '/api/admin/monitors/00000000-0000-4000-8000-000000000000', headers: auth })).statusCode).toBe(404);
      expect((await app.inject({ url: '/api/admin/monitors/not-a-uuid', headers: auth })).statusCode).toBe(400);
    });

    it('can ask for a check right now', async () => {
      const monitor = (await create()).json();
      await db.pool.query(`UPDATE monitors SET next_run_at = now() + interval '1 hour' WHERE id = $1`, [monitor.id]);
      const response = await app.inject({ method: 'POST', url: `/api/admin/monitors/${monitor.id}/check`, headers: auth });
      expect(response.statusCode).toBe(202);
      const { rows } = await db.pool.query('SELECT next_run_at <= now() AS due FROM monitors WHERE id = $1', [monitor.id]);
      expect(rows[0].due).toBe(true);
    });

    it('lists recent results, newest first, including retried attempts', async () => {
      const monitor = (await create()).json();
      await db.pool.query(
        `INSERT INTO check_results (monitor_id, attempt, checked_at, ok, latency_ms, error, counted) VALUES
           ($1, 1, now() - interval '2 minutes', false, 12, 'HTTP 503', false),
           ($1, 2, now() - interval '1 minute', true, 30, NULL, true)`,
        [monitor.id],
      );
      const response = await app.inject({ url: `/api/admin/monitors/${monitor.id}/results?limit=10`, headers: auth });
      const results = response.json();
      expect(results.map((result: { attempt: number }) => result.attempt)).toEqual([2, 1]);
      expect(results[1]).toMatchObject({ ok: false, counted: false, error: 'HTTP 503' });
    });
  });

  describe('public status', () => {
    it('is public and never leaks the monitor target', async () => {
      await create(httpMonitor({ config: { url: 'https://internal.example.com/secret-path' } }));
      const response = await app.inject({ url: '/api/status' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toContain('max-age');
      const page = response.json();
      expect(page).toMatchObject({ title: 'Test status', overall: 'unknown' });
      expect(page.monitors).toHaveLength(1);
      expect(page.monitors[0]).toMatchObject({ name: 'Marketing site', kind: 'http', status: 'unknown' });
      expect(page.monitors[0].days).toHaveLength(90);
      expect(response.body).not.toContain('secret-path');
      expect(response.body).not.toContain('internal.example.com');
    });

    it('hides private monitors', async () => {
      await create(httpMonitor({ name: 'Internal', isPublic: false }));
      const page = (await app.inject({ url: '/api/status' })).json();
      expect(page.monitors).toHaveLength(0);
    });
  });

  describe('webhooks', () => {
    it('adds, tests and removes a webhook', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/admin/webhooks',
        headers: auth,
        payload: { name: 'ops', url: 'https://hooks.slack.com/services/T000/B000/xxx', format: 'slack' },
      });
      expect(created.statusCode).toBe(201);
      const hook = created.json();

      const test = await app.inject({ method: 'POST', url: `/api/admin/webhooks/${hook.id}/test`, headers: auth });
      expect(test.statusCode).toBe(202);
      const deliveries = (await app.inject({ url: '/api/admin/deliveries', headers: auth })).json();
      expect(deliveries[0]).toMatchObject({ event: 'test', endpoint: 'ops', status: 'pending' });

      expect((await app.inject({ method: 'DELETE', url: `/api/admin/webhooks/${hook.id}`, headers: auth })).statusCode).toBe(204);
      expect((await app.inject({ method: 'POST', url: `/api/admin/webhooks/${hook.id}/test`, headers: auth })).statusCode).toBe(404);
    });

    it('rejects a webhook that is not an http(s) URL', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/admin/webhooks',
        headers: auth,
        payload: { name: 'bad', url: 'javascript:alert(1)' },
      });
      expect(response.statusCode).toBe(400);
    });
  });
});
