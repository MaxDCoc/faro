import type { MonitorView, WebhookView } from '@faro/core';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Header } from '../components/Header';
import { StatusPill } from '../components/StatusPill';
import { AdminClient, ApiError, type Delivery } from '../lib/api';

const STORAGE_KEY = 'faro-admin-key';

// sessionStorage: the key disappears when the tab closes. Wrapped in try/catch because storage can be blocked.
const readKey = () => {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
};
const saveKey = (key: string) => {
  try {
    if (key) sessionStorage.setItem(STORAGE_KEY, key);
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
};

function targetOf(monitor: MonitorView): string {
  const config = monitor.config as Record<string, unknown>;
  return monitor.kind === 'http' ? String(config.url ?? '') : `${String(config.host)}:${String(config.port)}`;
}

const statusOf = (monitor: MonitorView) =>
  monitor.status === 'down' ? 'down' : monitor.status === 'up' ? (monitor.failStreak > 0 ? 'degraded' : 'operational') : 'unknown';

type Notice = { kind: 'error' | 'ok'; text: string };

export function Admin({ navigate }: { navigate: (to: string) => void }) {
  const [key, setKey] = useState(readKey);
  const [draft, setDraft] = useState('');
  const client = useMemo(() => (key ? new AdminClient(key) : null), [key]);
  const [monitors, setMonitors] = useState<MonitorView[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookView[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    try {
      const [m, w, d] = await Promise.all([client.monitors(), client.webhooks(), client.deliveries()]);
      setMonitors(m);
      setWebhooks(w);
      setDeliveries(d);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        saveKey('');
        setKey('');
        setNotice({ kind: 'error', text: 'That API key was not accepted.' });
      } else {
        setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not load the data.' });
      }
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      setNotice({ kind: 'ok', text: done });
      await load();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Something went wrong.' });
    }
  }

  function signIn(event: FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (!next) return;
    saveKey(next);
    setKey(next);
    setDraft('');
    setNotice(null);
  }

  return (
    <div className="page admin" data-overall="unknown">
      <Header navigate={navigate} />
      <main className="wrap" id="content">
        <h1 className="admin-title">Admin</h1>

        {notice && (
          <p className="notice" data-kind={notice.kind} role={notice.kind === 'error' ? 'alert' : 'status'}>
            {notice.text}
          </p>
        )}

        {!client ? (
          <section className="panel" aria-labelledby="signin-title">
            <h2 id="signin-title">Sign in with an API key</h2>
            <p className="quiet">
              Create one with <code>npm run create-key -- "my laptop"</code>. In the Docker demo the key is{' '}
              <code>faro_demo_key_change_me</code>. It stays in this tab only.
            </p>
            <form onSubmit={signIn} className="form">
              <div className="field">
                <label htmlFor="api-key">API key</label>
                <input id="api-key" type="password" autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)} />
              </div>
              <button type="submit" className="btn btn--primary">
                Continue
              </button>
            </form>
          </section>
        ) : (
          <>
            <p className="admin-bar">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  saveKey('');
                  setKey('');
                  setMonitors([]);
                }}
              >
                Sign out
              </button>
            </p>

            <section className="panel" aria-labelledby="monitors-title">
              <h2 id="monitors-title">Monitors</h2>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Target</th>
                      <th scope="col">Every</th>
                      <th scope="col">State</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monitors.map((monitor) => (
                      <tr key={monitor.id}>
                        <th scope="row">
                          {monitor.name}
                          {!monitor.enabled && <span className="kind">paused</span>}
                        </th>
                        <td className="mono wrap-anywhere">{targetOf(monitor)}</td>
                        <td className="mono">{monitor.intervalSeconds} s</td>
                        <td>
                          <StatusPill status={statusOf(monitor)} />
                        </td>
                        <td className="actions">
                          <button type="button" className="btn" onClick={() => run(() => client.checkNow(monitor.id), `Check requested for ${monitor.name}.`)}>
                            Check now
                            <span className="sr-only"> for {monitor.name}</span>
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => run(() => client.setEnabled(monitor.id, !monitor.enabled), monitor.enabled ? `${monitor.name} paused.` : `${monitor.name} resumed.`)}
                          >
                            {monitor.enabled ? 'Pause' : 'Resume'}
                            <span className="sr-only"> {monitor.name}</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn--danger"
                            onClick={() => {
                              if (window.confirm(`Delete ${monitor.name} and all of its history? This cannot be undone.`)) {
                                void run(() => client.deleteMonitor(monitor.id), `${monitor.name} deleted.`);
                              }
                            }}
                          >
                            Delete
                            <span className="sr-only"> {monitor.name}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {monitors.length === 0 && <p className="quiet">No monitors yet. Add the first one below.</p>}
              </div>

              <MonitorForm onCreate={(body) => run(() => client.createMonitor(body), 'Monitor created.')} />
            </section>

            <section className="panel" aria-labelledby="webhooks-title">
              <h2 id="webhooks-title">Webhooks</h2>
              <p className="quiet">Incidents opening and resolving are sent to every webhook here, at least once, with an Idempotency-Key header.</p>
              <ul className="rows">
                {webhooks.map((hook) => (
                  <li key={hook.id}>
                    <span>
                      <strong>{hook.name}</strong> <span className="kind">{hook.format}</span>
                      <span className="mono wrap-anywhere muted-line">{hook.url}</span>
                    </span>
                    <span className="actions">
                      <button type="button" className="btn" onClick={() => run(() => client.testWebhook(hook.id), `Test message queued for ${hook.name}.`)}>
                        Send test
                        <span className="sr-only"> to {hook.name}</span>
                      </button>
                      <button type="button" className="btn btn--danger" onClick={() => run(() => client.deleteWebhook(hook.id), `${hook.name} removed.`)}>
                        Remove
                        <span className="sr-only"> {hook.name}</span>
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
              {webhooks.length === 0 && <p className="quiet">No webhooks yet.</p>}
              <WebhookForm onCreate={(body) => run(() => client.createWebhook(body), 'Webhook added.')} />

              {deliveries.length > 0 && (
                <>
                  <h3 className="subhead">Recent deliveries</h3>
                  <ul className="rows">
                    {deliveries.map((delivery) => (
                      <li key={delivery.id}>
                        <span>
                          <strong>{delivery.event}</strong> to {delivery.endpoint}
                          {delivery.lastError && <span className="mono muted-line">{delivery.lastError}</span>}
                        </span>
                        <span className="kind">
                          {delivery.status}, {delivery.attempts} {delivery.attempts === 1 ? 'attempt' : 'attempts'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function MonitorForm({ onCreate }: { onCreate: (body: unknown) => Promise<void> }) {
  const [kind, setKind] = useState<'http' | 'tcp'>('http');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('https://');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [interval, setIntervalSeconds] = useState('60');
  const [keyword, setKeyword] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const base = { kind, name: name.trim(), intervalSeconds: Number(interval) };
    await onCreate(
      kind === 'http'
        ? { ...base, config: { url: url.trim(), ...(keyword.trim() ? { keyword: keyword.trim() } : {}) } }
        : { ...base, config: { host: host.trim(), port: Number(port) } },
    );
    setName('');
  }

  return (
    <form className="form" onSubmit={submit} aria-label="Add a monitor">
      <h3 className="subhead">Add a monitor</h3>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="m-name">Name</label>
          <input id="m-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="m-kind">Type</label>
          <select id="m-kind" value={kind} onChange={(e) => setKind(e.target.value as 'http' | 'tcp')}>
            <option value="http">HTTP(S) request</option>
            <option value="tcp">TCP port</option>
          </select>
        </div>
        {kind === 'http' ? (
          <>
            <div className="field field--wide">
              <label htmlFor="m-url">URL</label>
              <input id="m-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="m-keyword">Must contain (optional)</label>
              <input id="m-keyword" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <label htmlFor="m-host">Host</label>
              <input id="m-host" required value={host} onChange={(e) => setHost(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="m-port">Port</label>
              <input id="m-port" type="number" min={1} max={65535} required value={port} onChange={(e) => setPort(e.target.value)} />
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="m-interval">Check every (seconds, 10 or more)</label>
          <input id="m-interval" type="number" min={10} max={86400} required value={interval} onChange={(e) => setIntervalSeconds(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn--primary">
        Add monitor
      </button>
    </form>
  );
}

function WebhookForm({ onCreate }: { onCreate: (body: unknown) => Promise<void> }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [format, setFormat] = useState<'slack' | 'discord' | 'generic'>('slack');

  async function submit(event: FormEvent) {
    event.preventDefault();
    await onCreate({ name: name.trim(), url: url.trim(), format });
    setName('');
    setUrl('');
  }

  return (
    <form className="form" onSubmit={submit} aria-label="Add a webhook">
      <h3 className="subhead">Add a webhook</h3>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="w-name">Name</label>
          <input id="w-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="w-format">Format</label>
          <select id="w-format" value={format} onChange={(e) => setFormat(e.target.value as 'slack' | 'discord' | 'generic')}>
            <option value="slack">Slack</option>
            <option value="discord">Discord</option>
            <option value="generic">Generic JSON</option>
          </select>
        </div>
        <div className="field field--wide">
          <label htmlFor="w-url">Webhook URL</label>
          <input id="w-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn--primary">
        Add webhook
      </button>
    </form>
  );
}
