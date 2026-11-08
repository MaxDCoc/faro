import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCheck } from '../src/checks';
import { runHttpCheck } from '../src/checks/http';
import { runTcpCheck } from '../src/checks/tcp';

const httpDefaults = { method: 'GET' as const, expectedStatusMin: 200, expectedStatusMax: 299 };

describe('checkers', () => {
  let server: http.Server;
  let base: string;
  let tcpServer: net.Server;
  let tcpPort: number;
  let closedPort: number;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/ok') res.end('hello from faro');
      else if (req.url === '/slow') setTimeout(() => res.end('late'), 1500);
      else if (req.url === '/redirect') res.writeHead(302, { location: '/ok' }).end();
      else if (req.url === '/teapot') res.writeHead(418).end('short and stout');
      else res.writeHead(503).end('maintenance');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    tcpServer = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', resolve));
    tcpPort = (tcpServer.address() as AddressInfo).port;

    // a port that was open a moment ago and is now closed
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    closedPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
  });

  describe('http', () => {
    it('passes on an expected status and reports latency and status code', async () => {
      const outcome = await runHttpCheck({ ...httpDefaults, url: `${base}/ok` }, 2000);
      expect(outcome).toMatchObject({ ok: true, statusCode: 200 });
      expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it('fails on an unexpected status and says what it expected', async () => {
      const outcome = await runHttpCheck({ ...httpDefaults, url: `${base}/broken` }, 2000);
      expect(outcome).toMatchObject({ ok: false, statusCode: 503, error: 'HTTP 503 (expected 200-299)' });
    });

    it('accepts any status inside a custom range', async () => {
      const outcome = await runHttpCheck({ ...httpDefaults, expectedStatusMin: 418, expectedStatusMax: 418, url: `${base}/teapot` }, 2000);
      expect(outcome.ok).toBe(true);
    });

    it('follows redirects', async () => {
      expect((await runHttpCheck({ ...httpDefaults, url: `${base}/redirect` }, 2000)).ok).toBe(true);
    });

    it('requires the keyword when one is configured', async () => {
      const found = await runHttpCheck({ ...httpDefaults, url: `${base}/ok`, keyword: 'hello' }, 2000);
      expect(found.ok).toBe(true);
      const missing = await runHttpCheck({ ...httpDefaults, url: `${base}/ok`, keyword: 'goodbye' }, 2000);
      expect(missing).toMatchObject({ ok: false, error: 'keyword "goodbye" not found' });
    });

    it('times out instead of waiting forever', async () => {
      const outcome = await runHttpCheck({ ...httpDefaults, url: `${base}/slow` }, 150);
      expect(outcome).toMatchObject({ ok: false, error: 'timeout after 150 ms' });
      expect(outcome.latencyMs).toBeLessThan(1000);
    });

    it('turns a refused connection into a failed result, not an exception', async () => {
      const outcome = await runHttpCheck({ ...httpDefaults, url: `http://127.0.0.1:${closedPort}/` }, 2000);
      expect(outcome.ok).toBe(false);
      expect(outcome.error).toMatch(/ECONNREFUSED/);
    });

    it('turns an unknown host into a failed result', async () => {
      const outcome = await runHttpCheck({ ...httpDefaults, url: 'http://faro-test-host.invalid/' }, 3000);
      expect(outcome.ok).toBe(false);
      expect(outcome.error).toBeTruthy();
    });
  });

  describe('tcp', () => {
    it('passes when the port accepts connections', async () => {
      const outcome = await runTcpCheck({ host: '127.0.0.1', port: tcpPort }, 2000);
      expect(outcome.ok).toBe(true);
      expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it('fails when nothing is listening', async () => {
      const outcome = await runTcpCheck({ host: '127.0.0.1', port: closedPort }, 2000);
      expect(outcome.ok).toBe(false);
      expect(outcome.error).toMatch(/ECONNREFUSED/);
    });
  });

  describe('runCheck', () => {
    const monitor = (kind: 'http' | 'tcp', config: Record<string, unknown>) => ({
      id: 'm',
      name: 'm',
      kind,
      config,
      timeoutMs: 2000,
      failureThreshold: 3,
      recoveryThreshold: 2,
    });

    it('dispatches by kind', async () => {
      expect((await runCheck(monitor('http', { ...httpDefaults, url: `${base}/ok` }))).ok).toBe(true);
      expect((await runCheck(monitor('tcp', { host: '127.0.0.1', port: tcpPort }))).ok).toBe(true);
    });

    it('reports a corrupt configuration as a failed check instead of crashing', async () => {
      expect(await runCheck(monitor('http', { url: 'not a url' }))).toMatchObject({ ok: false, error: 'invalid monitor configuration' });
      expect(await runCheck(monitor('tcp', { host: 'x' }))).toMatchObject({ ok: false, error: 'invalid monitor configuration' });
    });
  });
});
