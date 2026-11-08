export type MonitorKind = 'http' | 'tcp';

/** What the incident state machine tracks for one monitor. */
export type HealthStatus = 'unknown' | 'up' | 'down';

/** What the status page shows for one monitor. */
export type DisplayStatus = 'operational' | 'degraded' | 'down' | 'unknown';

/** The headline for the whole page. */
export type OverallStatus = 'operational' | 'degraded' | 'partial_outage' | 'major_outage' | 'unknown';

export type WebhookFormat = 'slack' | 'discord' | 'generic';

/**
 * Messages pushed to browsers over Server-Sent Events. The worker publishes them with
 * Postgres NOTIFY; the API listens and fans them out to every connected page.
 */
export type LiveEvent =
  | {
      type: 'check';
      monitorId: string;
      ok: boolean;
      latencyMs: number | null;
      at: string;
      status: DisplayStatus;
      since: string | null;
    }
  | {
      type: 'incident';
      action: 'opened' | 'resolved';
      monitorId: string;
      incidentId: number;
      at: string;
    };
