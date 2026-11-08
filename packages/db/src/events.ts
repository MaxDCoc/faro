import type { LiveEvent } from '@faro/core';
import pg from 'pg';

/** Postgres NOTIFY channel that carries LiveEvents from the worker (and API) to every API instance. */
export const CHANNEL = 'faro_events';

export interface Listener {
  close(): Promise<void>;
}

export interface ListenerLog {
  info(message: string): void;
  warn(message: string): void;
}

/**
 * Keeps one dedicated connection in LISTEN mode and reconnects with backoff when it drops.
 * Postgres only delivers a NOTIFY when the sending transaction commits, so a rolled-back check
 * never reaches the browser.
 */
export function listenForEvents(
  connectionString: string,
  onEvent: (event: LiveEvent) => void,
  log: ListenerLog = { info() {}, warn() {} },
): Listener {
  let client: pg.Client | null = null;
  let closed = false;
  let retryMs = 500;
  let timer: NodeJS.Timeout | null = null;

  const retrySoon = () => {
    if (closed || timer) return;
    client = null;
    timer = setTimeout(() => {
      timer = null;
      void connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 10_000);
  };

  const connect = async () => {
    if (closed) return;
    const next = new pg.Client({ connectionString, application_name: 'faro-listener' });
    next.on('notification', (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      try {
        onEvent(JSON.parse(message.payload) as LiveEvent);
      } catch {
        // a malformed payload is not worth dropping the connection for
      }
    });
    next.on('error', () => {
      void next.end().catch(() => {});
      retrySoon();
    });
    next.on('end', retrySoon);
    try {
      await next.connect();
      await next.query(`LISTEN ${CHANNEL}`);
      client = next;
      retryMs = 500;
      log.info('listening for live events');
    } catch {
      log.warn(`could not listen for events, retrying in ${retryMs} ms`);
      void next.end().catch(() => {});
      retrySoon();
    }
  };

  void connect();

  return {
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (client) {
        client.removeAllListeners();
        await client.end().catch(() => {});
      }
    },
  };
}
