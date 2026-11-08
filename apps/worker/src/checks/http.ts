import type { HttpConfig } from '@faro/core';
import type { CheckOutcome } from '@faro/db';

const MAX_BODY_BYTES = 1_000_000;
const USER_AGENT = 'Faro-Monitor/0.1';

/** Turns the many shapes of "fetch failed" into one short, human sentence for the status page and the logs. */
export function describeError(error: unknown, timeoutMs?: number): string {
  if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return timeoutMs ? `timeout after ${timeoutMs} ms` : 'timeout';
  }
  const err = error as { message?: string; cause?: { code?: string; message?: string } } | null;
  if (err?.cause?.message) return err.cause.message; // e.g. "connect ECONNREFUSED 127.0.0.1:9"
  if (err?.cause?.code) return err.cause.code;
  return err?.message ?? String(error);
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let received = 0;
  while (received < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return text;
}

/**
 * One HTTP(S) check. Latency is the time until the response is usable: headers, or the whole body
 * (up to 1 MB) when a keyword has to be searched for. Nothing here throws: every failure is a result.
 */
export async function runHttpCheck(config: HttpConfig, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<CheckOutcome> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  try {
    const response = await fetchImpl(config.url, {
      method: config.method,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT, accept: '*/*' },
    });
    const statusCode = response.status;

    if (statusCode < config.expectedStatusMin || statusCode > config.expectedStatusMax) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        latencyMs: elapsed(),
        statusCode,
        error: `HTTP ${statusCode} (expected ${config.expectedStatusMin}-${config.expectedStatusMax})`,
      };
    }

    if (config.keyword && config.method !== 'HEAD') {
      const body = await readBodyCapped(response, MAX_BODY_BYTES);
      if (!body.includes(config.keyword)) {
        return { ok: false, latencyMs: elapsed(), statusCode, error: `keyword "${config.keyword}" not found` };
      }
    } else {
      await response.body?.cancel().catch(() => {});
    }
    return { ok: true, latencyMs: elapsed(), statusCode };
  } catch (error) {
    return { ok: false, latencyMs: elapsed(), error: describeError(error, timeoutMs) };
  }
}
