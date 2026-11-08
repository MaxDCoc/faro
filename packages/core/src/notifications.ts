import type { WebhookFormat } from './types';

/** The event stored in the outbox. Timestamps are ISO-8601 strings so the payload is plain JSON. */
export interface NotificationEvent {
  /** Stable id, also used as the idempotency key: `incident:<id>:opened`. */
  id: string;
  type: 'incident.opened' | 'incident.resolved' | 'test';
  at: string;
  monitor: { id: string; name: string };
  incident?: {
    id: number;
    openedAt: string;
    resolvedAt?: string | null;
    cause?: string | null;
  };
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const COLOR = { opened: 0xe5484d, resolved: 0x30a46c, test: 0x6e7b8b };

function describeEvent(event: NotificationEvent): { headline: string; detail: string; color: number } {
  const name = event.monitor.name;
  switch (event.type) {
    case 'incident.opened': {
      const cause = event.incident?.cause;
      return {
        headline: `🔴 ${name} is down`,
        detail: cause ? `Cause: ${cause}` : 'The check is failing.',
        color: COLOR.opened,
      };
    }
    case 'incident.resolved': {
      const openedAt = event.incident?.openedAt;
      const resolvedAt = event.incident?.resolvedAt ?? event.at;
      const duration = openedAt ? formatDuration(Date.parse(resolvedAt) - Date.parse(openedAt)) : null;
      return {
        headline: `🟢 ${name} recovered`,
        detail: duration ? `Back to normal after ${duration}.` : 'Back to normal.',
        color: COLOR.resolved,
      };
    }
    default:
      return {
        headline: `🧪 Test notification for ${name}`,
        detail: 'This is a test message from Faro. Nothing is wrong.',
        color: COLOR.test,
      };
  }
}

/** Slack and Discord both accept a JSON body on an incoming-webhook URL; the shapes differ. */
export function buildNotification(event: NotificationEvent, format: WebhookFormat): Record<string, unknown> {
  const { headline, detail, color } = describeEvent(event);
  switch (format) {
    case 'slack':
      return { text: `${headline}\n${detail}` };
    case 'discord':
      return { embeds: [{ title: headline, description: detail, color, timestamp: event.at }] };
    default:
      return { source: 'faro', ...event };
  }
}

export type DeliveryVerdict = 'ok' | 'retry' | 'dead';

/**
 * What to do with a webhook response. `null` means we never got one (network error, timeout).
 * Client errors (400, 404...) will not fix themselves, so we stop instead of hammering the endpoint.
 */
export function classifyDelivery(status: number | null): DeliveryVerdict {
  if (status === null) return 'retry';
  if (status >= 200 && status < 300) return 'ok';
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retry';
  return 'dead';
}
