import { aggregateUptime, overallStatus, type LiveEvent, type StatusPage } from '@faro/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchStatus } from './api';

export type Connection = 'connecting' | 'live' | 'reconnecting';
type CheckEvent = Extract<LiveEvent, { type: 'check' }>;

/**
 * Folds one live "check" event into the page without waiting for the next fetch: latest state, a new
 * point in the sparkline, and today's bar. Pure, so it is easy to test. The periodic refetch
 * replaces the page with the server's numbers, which is what keeps this honest.
 */
export function applyCheckEvent(page: StatusPage, event: CheckEvent): StatusPage {
  const monitors = page.monitors.map((monitor) => {
    if (monitor.id !== event.monitorId) return monitor;

    const days = monitor.days.map((day, index) =>
      index === monitor.days.length - 1 ? { ...day, total: day.total + 1, ok: day.ok + (event.ok ? 1 : 0) } : day,
    );
    return {
      ...monitor,
      status: event.status,
      since: event.since,
      lastCheckedAt: event.at,
      latencyMs: event.ok ? event.latencyMs : monitor.latencyMs,
      recent: [...monitor.recent, { at: event.at, ok: event.ok, latencyMs: event.latencyMs }].slice(-60),
      days,
      uptime90d: aggregateUptime(days),
    };
  });
  return { ...page, monitors, overall: overallStatus(monitors.map((monitor) => monitor.status)) };
}

/** Loads the status page, keeps it fresh with Server-Sent Events, and resyncs on reconnect. */
export function useStatus() {
  const [page, setPage] = useState<StatusPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const refetchTimer = useRef<number | undefined>(undefined);

  const refetch = useCallback(async () => {
    try {
      setPage(await fetchStatus());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load the status');
    }
  }, []);

  const refetchSoon = useCallback(() => {
    window.clearTimeout(refetchTimer.current);
    refetchTimer.current = window.setTimeout(refetch, 300);
  }, [refetch]);

  useEffect(() => {
    void refetch();
    const interval = window.setInterval(refetch, 30_000);
    return () => window.clearInterval(interval);
  }, [refetch]);

  useEffect(() => {
    const source = new EventSource('/api/events');
    let wasDown = false;

    source.addEventListener('hello', () => {
      setConnection('live');
      if (wasDown) {
        wasDown = false;
        void refetch(); // we may have missed events while disconnected
      }
    });
    source.addEventListener('check', (message) => {
      const event = JSON.parse((message as MessageEvent<string>).data) as CheckEvent;
      setPage((current) => (current ? applyCheckEvent(current, event) : current));
    });
    source.addEventListener('incident', refetchSoon);
    source.onerror = () => {
      wasDown = true;
      setConnection('reconnecting'); // EventSource retries on its own
    };

    return () => {
      source.close();
      window.clearTimeout(refetchTimer.current);
    };
  }, [refetch, refetchSoon]);

  return { page, error, connection, refetch };
}

/** A clock that ticks every second, so "8 s ago" keeps moving. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
