import type { HealthStatus, MonitorKind } from '@faro/core';

export type MonitorRow = {
  id: string;
  name: string;
  description: string | null;
  kind: MonitorKind;
  config: Record<string, unknown>;
  intervalSeconds: number;
  timeoutMs: number;
  failureThreshold: number;
  recoveryThreshold: number;
  enabled: boolean;
  isPublic: boolean;
  sortOrder: number;
  nextRunAt: Date;
  status: HealthStatus;
  failStreak: number;
  successStreak: number;
  streakStartedAt: Date | null;
  statusSince: Date | null;
  lastObservedAt: Date | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** What a check produced. `latencyMs` is null when no response was ever received. */
export type CheckOutcome = {
  ok: boolean;
  latencyMs: number | null;
  statusCode?: number | null;
  error?: string | null;
};
