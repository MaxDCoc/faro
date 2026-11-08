import { describe, expect, it } from 'vitest';
import { buildNotification, classifyDelivery, formatDuration, type NotificationEvent } from '../src/notifications';

const opened: NotificationEvent = {
  id: 'incident:42:opened',
  type: 'incident.opened',
  at: '2026-01-01T12:00:00.000Z',
  monitor: { id: 'm1', name: 'Payments API' },
  incident: {
    id: 42,
    openedAt: '2026-01-01T11:58:00.000Z',
    resolvedAt: null,
    cause: 'HTTP 503 (expected 200-299)',
  },
};

const resolved: NotificationEvent = {
  id: 'incident:42:resolved',
  type: 'incident.resolved',
  at: '2026-01-01T12:13:00.000Z',
  monitor: { id: 'm1', name: 'Payments API' },
  incident: {
    id: 42,
    openedAt: '2026-01-01T11:58:00.000Z',
    resolvedAt: '2026-01-01T12:12:00.000Z',
    cause: 'HTTP 503 (expected 200-299)',
  },
};

describe('buildNotification', () => {
  it('builds a Slack message with the monitor and the cause', () => {
    const body = buildNotification(opened, 'slack') as { text: string };
    expect(body.text).toContain('Payments API');
    expect(body.text).toContain('down');
    expect(body.text).toContain('HTTP 503');
  });

  it('builds a Discord embed with a colour and the event timestamp', () => {
    const body = buildNotification(opened, 'discord') as {
      embeds: { title: string; description: string; color: number; timestamp: string }[];
    };
    expect(body.embeds).toHaveLength(1);
    expect(body.embeds[0]!.title).toContain('Payments API');
    expect(body.embeds[0]!.description).toContain('HTTP 503');
    expect(typeof body.embeds[0]!.color).toBe('number');
    expect(body.embeds[0]!.timestamp).toBe(opened.at);
  });

  it('uses a different colour for recoveries', () => {
    const a = buildNotification(opened, 'discord') as { embeds: { color: number }[] };
    const b = buildNotification(resolved, 'discord') as { embeds: { color: number }[] };
    expect(a.embeds[0]!.color).not.toBe(b.embeds[0]!.color);
  });

  it('says how long the incident lasted when it resolves', () => {
    const body = buildNotification(resolved, 'slack') as { text: string };
    expect(body.text).toContain('recovered');
    expect(body.text).toContain('14 min');
  });

  it('sends the raw event for generic webhooks', () => {
    expect(buildNotification(opened, 'generic')).toMatchObject({
      source: 'faro',
      id: 'incident:42:opened',
      type: 'incident.opened',
      monitor: { id: 'm1', name: 'Payments API' },
    });
  });

  it('labels test events so nobody mistakes them for an outage', () => {
    const test: NotificationEvent = { id: 'test:1', type: 'test', at: opened.at, monitor: opened.monitor };
    const body = buildNotification(test, 'slack') as { text: string };
    expect(body.text.toLowerCase()).toContain('test');
    expect(body.text.toLowerCase()).not.toContain('is down');
  });
});

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(45_000)).toBe('45 s');
    expect(formatDuration(90_000)).toBe('1 min');
    expect(formatDuration(14 * 60_000)).toBe('14 min');
    expect(formatDuration(65 * 60_000)).toBe('1 h 5 min');
    expect(formatDuration(2 * 3_600_000)).toBe('2 h');
  });

  it('never returns a negative duration', () => {
    expect(formatDuration(-5)).toBe('0 s');
  });
});

describe('classifyDelivery', () => {
  it('accepts any 2xx', () => {
    expect(classifyDelivery(200)).toBe('ok');
    expect(classifyDelivery(204)).toBe('ok');
  });

  it('retries network failures, timeouts, rate limits and 5xx', () => {
    expect(classifyDelivery(null)).toBe('retry');
    expect(classifyDelivery(408)).toBe('retry');
    expect(classifyDelivery(429)).toBe('retry');
    expect(classifyDelivery(500)).toBe('retry');
    expect(classifyDelivery(503)).toBe('retry');
  });

  it('gives up on responses that will never succeed', () => {
    expect(classifyDelivery(400)).toBe('dead');
    expect(classifyDelivery(404)).toBe('dead');
    expect(classifyDelivery(301)).toBe('dead');
  });
});
