import { describe, expect, it } from 'vitest';
import { createMonitorSchema, createWebhookSchema, updateMonitorSchema } from '../src/schemas';

describe('createMonitorSchema', () => {
  it('fills sensible defaults for an HTTP monitor', () => {
    const monitor = createMonitorSchema.parse({ kind: 'http', name: 'API', config: { url: 'https://example.com/health' } });
    expect(monitor).toMatchObject({
      kind: 'http',
      name: 'API',
      intervalSeconds: 60,
      timeoutMs: 10_000,
      failureThreshold: 3,
      recoveryThreshold: 2,
      enabled: true,
      config: { url: 'https://example.com/health', method: 'GET', expectedStatusMin: 200, expectedStatusMax: 299 },
    });
  });

  it('accepts a TCP monitor', () => {
    const monitor = createMonitorSchema.parse({ kind: 'tcp', name: 'DB', config: { host: 'db.internal', port: 5432 } });
    expect(monitor.config).toEqual({ host: 'db.internal', port: 5432 });
  });

  it('keeps an optional keyword and a custom status range', () => {
    const monitor = createMonitorSchema.parse({
      kind: 'http',
      name: 'Home',
      config: { url: 'https://example.com', keyword: 'Welcome', expectedStatusMin: 200, expectedStatusMax: 200 },
    });
    expect(monitor.config).toMatchObject({ keyword: 'Welcome', expectedStatusMax: 200 });
  });

  it('rejects URLs that are not http(s)', () => {
    expect(() => createMonitorSchema.parse({ kind: 'http', name: 'x', config: { url: 'ftp://example.com' } })).toThrow();
    expect(() => createMonitorSchema.parse({ kind: 'http', name: 'x', config: { url: 'not a url' } })).toThrow();
  });

  it('rejects intervals shorter than 10 seconds', () => {
    expect(() =>
      createMonitorSchema.parse({ kind: 'tcp', name: 'x', intervalSeconds: 5, config: { host: 'h', port: 80 } }),
    ).toThrow();
  });

  it('rejects a timeout longer than the interval', () => {
    expect(() =>
      createMonitorSchema.parse({
        kind: 'tcp',
        name: 'x',
        intervalSeconds: 10,
        timeoutMs: 20_000,
        config: { host: 'h', port: 80 },
      }),
    ).toThrow(/timeout/i);
  });

  it('rejects invalid ports and inverted status ranges', () => {
    expect(() => createMonitorSchema.parse({ kind: 'tcp', name: 'x', config: { host: 'h', port: 70_000 } })).toThrow();
    expect(() =>
      createMonitorSchema.parse({
        kind: 'http',
        name: 'x',
        config: { url: 'https://example.com', expectedStatusMin: 300, expectedStatusMax: 200 },
      }),
    ).toThrow();
  });

  it('rejects hosts with spaces or slashes', () => {
    expect(() => createMonitorSchema.parse({ kind: 'tcp', name: 'x', config: { host: 'a b/c', port: 80 } })).toThrow();
  });

  it('rejects an empty name', () => {
    expect(() => createMonitorSchema.parse({ kind: 'tcp', name: '   ', config: { host: 'h', port: 80 } })).toThrow();
  });
});

describe('updateMonitorSchema', () => {
  it('allows partial updates', () => {
    expect(updateMonitorSchema.parse({ enabled: false })).toEqual({ enabled: false });
  });

  it('still validates the fields it receives', () => {
    expect(() => updateMonitorSchema.parse({ intervalSeconds: 1 })).toThrow();
  });
});

describe('createWebhookSchema', () => {
  it('defaults to the generic format', () => {
    expect(createWebhookSchema.parse({ name: 'ops', url: 'https://hooks.example.com/abc' }).format).toBe('generic');
  });

  it('accepts slack and discord', () => {
    expect(createWebhookSchema.parse({ name: 'ops', url: 'https://hooks.slack.com/x', format: 'slack' }).format).toBe('slack');
    expect(createWebhookSchema.parse({ name: 'ops', url: 'https://discord.com/api/webhooks/x', format: 'discord' }).format).toBe('discord');
  });

  it('rejects non-http URLs', () => {
    expect(() => createWebhookSchema.parse({ name: 'ops', url: 'javascript:alert(1)' })).toThrow();
  });
});
