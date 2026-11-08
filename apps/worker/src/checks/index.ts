import { httpConfigSchema, tcpConfigSchema } from '@faro/core';
import type { CheckOutcome, ClaimedJob } from '@faro/db';
import { runHttpCheck } from './http';
import { runTcpCheck } from './tcp';

export { runHttpCheck, runTcpCheck };

/** Picks the right checker for a monitor. A corrupt configuration becomes a failed check, never a crash. */
export async function runCheck(monitor: ClaimedJob['monitor']): Promise<CheckOutcome> {
  if (monitor.kind === 'http') {
    const config = httpConfigSchema.safeParse(monitor.config);
    if (!config.success) return { ok: false, latencyMs: null, error: 'invalid monitor configuration' };
    return runHttpCheck(config.data, monitor.timeoutMs);
  }
  const config = tcpConfigSchema.safeParse(monitor.config);
  if (!config.success) return { ok: false, latencyMs: null, error: 'invalid monitor configuration' };
  return runTcpCheck(config.data, monitor.timeoutMs);
}
