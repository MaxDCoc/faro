import type { LiveEvent } from '@faro/core';
import type { ServerResponse } from 'node:http';

/**
 * Fan-out for Server-Sent Events. Every browser holds one open response; `publish` writes one event
 * to all of them. A comment line ("heartbeat") every 15 s keeps proxies from closing idle streams and
 * lets us notice clients that vanished without saying goodbye.
 */
export class SseHub {
  private readonly clients = new Set<ServerResponse>();
  private readonly heartbeat: NodeJS.Timeout;

  constructor(heartbeatMs = 15_000) {
    this.heartbeat = setInterval(() => this.write(': heartbeat\n\n'), heartbeatMs);
    this.heartbeat.unref();
  }

  get size(): number {
    return this.clients.size;
  }

  /** Registers a response. Returns the function that removes it again. */
  add(response: ServerResponse): () => void {
    this.clients.add(response);
    return () => {
      this.clients.delete(response);
    };
  }

  publish(event: LiveEvent): void {
    this.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  private write(chunk: string): void {
    for (const response of this.clients) {
      try {
        response.write(chunk);
      } catch {
        this.clients.delete(response);
      }
    }
  }

  /** Ends every stream (used on shutdown, otherwise app.close() would wait for them forever). */
  closeAll(): void {
    clearInterval(this.heartbeat);
    for (const response of this.clients) response.end();
    this.clients.clear();
  }
}
