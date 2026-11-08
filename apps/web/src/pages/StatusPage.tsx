import { aggregateUptime, formatUptime, type OverallStatus, type StatusPage as StatusPageData } from '@faro/core';
import { useEffect, useRef, useState } from 'react';
import { Header } from '../components/Header';
import { Incidents } from '../components/Incidents';
import { MonitorRow } from '../components/MonitorRow';
import { ago } from '../lib/format';
import { useNow, useStatus } from '../lib/useStatus';

const downCount = (page: StatusPageData) => page.monitors.filter((monitor) => monitor.status === 'down').length;

const COPY: Record<OverallStatus, { title: string; sub: (page: StatusPageData) => string }> = {
  operational: { title: 'All systems operational', sub: () => 'Every service passed its latest check.' },
  degraded: {
    title: 'Some checks are failing',
    sub: () => 'A recent check failed. An incident opens only if the failures continue.',
  },
  partial_outage: {
    title: 'Part of the system is down',
    sub: (page) =>
      `${downCount(page)} of ${page.monitors.length} services ${downCount(page) === 1 ? 'has' : 'have'} an open incident.`,
  },
  major_outage: { title: 'Everything is down', sub: () => 'Every monitored service has an open incident.' },
  unknown: { title: 'Waiting for the first checks', sub: () => 'Results appear here within a few seconds.' },
};

function SkeletonRows() {
  return (
    <ul className="services" aria-busy="true" aria-label="Loading services">
      {[0, 1, 2].map((index) => (
        <li key={index} className="service">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--bars" />
        </li>
      ))}
    </ul>
  );
}

export function StatusPage({ navigate }: { navigate: (to: string) => void }) {
  const { page, error, connection, refetch } = useStatus();
  const now = useNow();
  const [announcement, setAnnouncement] = useState('');
  const lastOverall = useRef<OverallStatus | null>(null);

  const overall = page?.overall ?? 'unknown';

  useEffect(() => {
    document.title = page ? `${page.title}: ${COPY[overall].title}` : 'Faro Status';
  }, [page, overall]);

  // Tell screen readers when the headline changes, but not on every check.
  useEffect(() => {
    if (!page) return;
    if (lastOverall.current !== null && lastOverall.current !== overall) setAnnouncement(COPY[overall].title);
    lastOverall.current = overall;
  }, [page, overall]);

  const allDays = page?.monitors.flatMap((monitor) => monitor.days) ?? [];
  const newest = page?.monitors.reduce<string | null>(
    (latest, monitor) => (monitor.lastCheckedAt && (!latest || monitor.lastCheckedAt > latest) ? monitor.lastCheckedAt : latest),
    null,
  );

  return (
    <div className="page" data-overall={overall}>
      <a className="skip" href="#content">
        Skip to the services
      </a>
      <Header navigate={navigate} connection={connection} />

      <main id="content" className="wrap">
        <section className="hero" aria-labelledby="headline">
          <div className="beam" aria-hidden="true" />
          <h1 id="headline">{COPY[overall].title}</h1>
          <p>{page ? COPY[overall].sub(page) : 'Loading the latest results.'}</p>
          {page && (
            <p className="hero-meta">
              {page.monitors.length} {page.monitors.length === 1 ? 'service' : 'services'}, {formatUptime(aggregateUptime(allDays))} uptime over
              90 days, last check {ago(newest ?? null, now)}
            </p>
          )}
          <p className="sr-only" role="status" aria-live="polite">
            {announcement}
          </p>
        </section>

        {page?.demoNotice && (
          <p className="notice" role="note">
            {page.demoNotice}
          </p>
        )}

        {error && !page && (
          <div className="error" role="alert">
            <p>
              <strong>The status could not be loaded.</strong> {error}
            </p>
            <button type="button" className="btn" onClick={() => void refetch()}>
              Try again
            </button>
          </div>
        )}

        <section className="section" aria-labelledby="services-title">
          <h2 id="services-title">Services</h2>
          {!page && !error && <SkeletonRows />}
          {page && page.monitors.length === 0 && (
            <p className="quiet">
              Nothing is being monitored yet. Add a monitor from the <a href="/admin">admin page</a> or with the API.
            </p>
          )}
          {page && page.monitors.length > 0 && (
            <ul className="services">
              {page.monitors.map((monitor) => (
                <MonitorRow key={monitor.id} monitor={monitor} now={now} />
              ))}
            </ul>
          )}
        </section>

        {page && <Incidents incidents={page.incidents} now={now} />}
      </main>

      <footer className="wrap footer">
        <span>Faro, an open-source uptime monitor</span>
        <a href="/docs">API documentation</a>
        <a href="/api/status">Status as JSON</a>
        {page && <span>Updated {ago(page.generatedAt, now)}</span>}
      </footer>
    </div>
  );
}
