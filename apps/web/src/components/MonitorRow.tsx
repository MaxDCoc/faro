import { formatUptime, type PublicMonitor } from '@faro/core';
import { ago, latencyLabel, timeLabel } from '../lib/format';
import { Sparkline } from './Sparkline';
import { StatusPill } from './StatusPill';
import { UptimeBar } from './UptimeBar';

function stateSentence(monitor: PublicMonitor, now: number): string {
  switch (monitor.status) {
    case 'down':
      return monitor.since ? `Down since ${timeLabel(monitor.since)}` : 'Down';
    case 'degraded':
      return `Recent checks are failing. Last check ${ago(monitor.lastCheckedAt, now)}`;
    case 'operational':
      return `Last check ${ago(monitor.lastCheckedAt, now)}`;
    default:
      return 'Waiting for the first check';
  }
}

export function MonitorRow({ monitor, now }: { monitor: PublicMonitor; now: number }) {
  const showLatency = monitor.status === 'operational' || monitor.status === 'degraded';

  return (
    <li className="service" data-status={monitor.status}>
      <div className="service-head">
        <div className="service-title">
          <h3>{monitor.name}</h3>
          <span className="kind">{monitor.kind.toUpperCase()}</span>
        </div>
        <div className="service-live">
          <Sparkline points={monitor.recent} name={monitor.name} />
          <span className="latency">{showLatency ? latencyLabel(monitor.latencyMs) : 'n/a'}</span>
        </div>
        <StatusPill status={monitor.status} />
      </div>
      {monitor.description && <p className="service-desc">{monitor.description}</p>}
      <UptimeBar days={monitor.days} label={`${monitor.name} daily uptime`} />
      <div className="service-foot">
        <span>
          <span className="wide-only">{monitor.days.length} days ago</span>
          <span className="narrow-only">{Math.floor(monitor.days.length / 2)} days ago</span>
        </span>
        <span className="uptime">{formatUptime(monitor.uptime90d)} uptime</span>
        <span>Today</span>
      </div>
      <p className="service-state">{stateSentence(monitor, now)}</p>
    </li>
  );
}
