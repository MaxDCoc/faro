import pino, { type Logger } from 'pino';

export type { Logger };

/** Structured JSON logs (one object per line), ready for any log shipper. */
export function createLogger(level: string, workerId: string): Logger {
  return pino({
    level,
    name: 'faro-worker',
    base: { worker: workerId },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
