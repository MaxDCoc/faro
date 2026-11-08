import { createPool } from '@faro/db';
import type { FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { SseHub } from '../src/sse';

/** Reads a streaming response until `done(text)` is true, failing after 3 s instead of hanging. */
async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, done: (text: string) => boolean): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`stream timed out; got: ${text}`)), 3000));
  while (!done(text)) {
    const chunk = await Promise.race([reader.read(), timeout]);
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

const waitFor = async (condition: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
};

describe('live events over Server-Sent Events', () => {
  let app: FastifyInstance;
  let hub: SseHub;
  let base: string;
  // The stream never touches the database, so a pool that was never connected is enough here.
  const pool = createPool('postgres://nobody:nothing@127.0.0.1:1/none');

  beforeAll(async () => {
    hub = new SseHub(100); // fast heartbeat so the test does not wait 15 s
    app = await buildApp({ pool, config: loadConfig({ LOG_LEVEL: 'silent' }), hub, logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    hub.closeAll();
    await app.close();
    await pool.end();
  });

  it('greets the browser and then streams every published event', async () => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/events`, { signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');

    const reader = response.body!.getReader();
    const greeting = await readUntil(reader, (text) => text.includes('event: hello'));
    expect(greeting).toContain('retry: 3000');

    hub.publish({ type: 'check', monitorId: 'm1', ok: true, latencyMs: 42, at: '2026-01-01T00:00:00.000Z', status: 'operational', since: null });
    const stream = await readUntil(reader, (text) => text.includes('event: check') && text.includes('\n\n'));
    const data = stream.split('\n').find((line) => line.startsWith('data: '))!;
    expect(JSON.parse(data.slice(6))).toMatchObject({ type: 'check', monitorId: 'm1', latencyMs: 42 });

    controller.abort();
  });

  it('keeps the connection alive with heartbeats', async () => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/events`, { signal: controller.signal });
    const text = await readUntil(response.body!.getReader(), (seen) => seen.includes(': heartbeat'));
    expect(text).toContain(': heartbeat');
    controller.abort();
  });

  it('counts connected browsers and forgets the ones that leave', async () => {
    await waitFor(() => hub.size === 0); // connections from the tests above may still be closing
    const controller = new AbortController();
    const before = hub.size;
    const response = await fetch(`${base}/api/events`, { signal: controller.signal });
    await readUntil(response.body!.getReader(), (text) => text.includes('event: hello'));
    expect(hub.size).toBe(before + 1);

    controller.abort();
    await waitFor(() => hub.size === before);
    expect(hub.size).toBe(before);
  });
});
