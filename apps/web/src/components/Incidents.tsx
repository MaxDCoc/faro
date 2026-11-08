import { formatDuration, type PublicIncident } from '@faro/core';
import { dayLabel, timeLabel } from '../lib/format';

function groupByDay(incidents: PublicIncident[]): { day: string; items: PublicIncident[] }[] {
  const groups = new Map<string, PublicIncident[]>();
  for (const incident of incidents) {
    const day = incident.openedAt.slice(0, 10);
    groups.set(day, [...(groups.get(day) ?? []), incident]);
  }
  return [...groups.entries()].map(([day, items]) => ({ day, items }));
}

export function Incidents({ incidents, now }: { incidents: PublicIncident[]; now: number }) {
  const open = incidents.filter((incident) => !incident.resolvedAt);
  const groups = groupByDay(incidents.filter((incident) => incident.resolvedAt));

  return (
    <section className="section" aria-labelledby="incidents-title">
      <h2 id="incidents-title">Incidents</h2>

      {open.length === 0 ? (
        <p className="quiet">No open incidents.</p>
      ) : (
        <ul className="incident-list">
          {open.map((incident) => (
            <li key={incident.id} className="incident incident--open">
              <strong>{incident.monitorName} is down</strong>
              <span className="incident-meta">
                Started {timeLabel(incident.openedAt)}, ongoing for {formatDuration(now - Date.parse(incident.openedAt))}
              </span>
              {incident.cause && <code className="cause">{incident.cause}</code>}
            </li>
          ))}
        </ul>
      )}

      <h3 className="subhead">Past 30 days</h3>
      {groups.length === 0 ? (
        <p className="quiet">No incidents in the last 30 days.</p>
      ) : (
        groups.map((group) => (
          <div key={group.day} className="day-group">
            <h4>{dayLabel(group.day)}</h4>
            <ul className="incident-list">
              {group.items.map((incident) => (
                <li key={incident.id} className="incident">
                  <strong>{incident.monitorName} was unavailable</strong>
                  <span className="incident-meta">
                    {timeLabel(incident.openedAt)}, resolved after{' '}
                    {formatDuration(Date.parse(incident.resolvedAt!) - Date.parse(incident.openedAt))}
                  </span>
                  {incident.cause && <code className="cause">{incident.cause}</code>}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
