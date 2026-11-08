import type { TcpConfig } from '@faro/core';
import type { CheckOutcome } from '@faro/db';
import net from 'node:net';

/** A TCP check succeeds if the three-way handshake completes. Latency is the time that took. */
export function runTcpCheck(config: TcpConfig, timeoutMs: number): Promise<CheckOutcome> {
  return new Promise((resolve) => {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const socket = net.connect({ host: config.host, port: config.port });
    let settled = false;

    const finish = (outcome: CheckOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };

    const timer = setTimeout(
      () => finish({ ok: false, latencyMs: elapsed(), error: `timeout after ${timeoutMs} ms` }),
      timeoutMs,
    );
    socket.once('connect', () => finish({ ok: true, latencyMs: elapsed() }));
    socket.once('error', (error) => finish({ ok: false, latencyMs: elapsed(), error: error.message }));
  });
}
