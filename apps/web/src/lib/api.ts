import type { MonitorView, StatusPage, WebhookView } from '@faro/core';

export async function fetchStatus(signal?: AbortSignal): Promise<StatusPage> {
  const response = await fetch('/api/status', { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`The status request failed (HTTP ${response.status})`);
  return (await response.json()) as StatusPage;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Delivery = {
  id: number;
  event: string;
  endpoint: string;
  status: 'pending' | 'delivered' | 'dead';
  attempts: number;
  lastError: string | null;
  createdAt: string;
};

/** Thin client for the admin endpoints. The key travels as a Bearer token and is only kept in sessionStorage. */
export class AdminClient {
  constructor(private readonly key: string) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`/api/admin${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
    });
    if (response.status === 204) return undefined as T;
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    if (!response.ok) throw new ApiError(response.status, body.message ?? `Request failed (HTTP ${response.status})`);
    return body as T;
  }

  monitors = () => this.request<MonitorView[]>('/monitors');
  createMonitor = (body: unknown) => this.request<MonitorView>('/monitors', { method: 'POST', body: JSON.stringify(body) });
  setEnabled = (id: string, enabled: boolean) =>
    this.request<MonitorView>(`/monitors/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
  deleteMonitor = (id: string) => this.request<void>(`/monitors/${id}`, { method: 'DELETE' });
  checkNow = (id: string) => this.request<unknown>(`/monitors/${id}/check`, { method: 'POST' });

  webhooks = () => this.request<WebhookView[]>('/webhooks');
  createWebhook = (body: unknown) => this.request<WebhookView>('/webhooks', { method: 'POST', body: JSON.stringify(body) });
  deleteWebhook = (id: string) => this.request<void>(`/webhooks/${id}`, { method: 'DELETE' });
  testWebhook = (id: string) => this.request<unknown>(`/webhooks/${id}/test`, { method: 'POST' });
  deliveries = () => this.request<Delivery[]>('/deliveries?limit=10');
}
