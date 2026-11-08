import type { DisplayStatus } from '@faro/core';
import { CheckCircle, Clock, Warning, XCircle } from '@phosphor-icons/react';

const META = {
  operational: { label: 'Operational', Icon: CheckCircle },
  degraded: { label: 'Degraded', Icon: Warning },
  down: { label: 'Down', Icon: XCircle },
  unknown: { label: 'Pending', Icon: Clock },
} as const;

/** Colour is never the only signal: every state has its own icon and its own word. */
export function StatusPill({ status }: { status: DisplayStatus }) {
  const { label, Icon } = META[status];
  return (
    <span className="pill" data-status={status}>
      <Icon size={16} weight="bold" aria-hidden="true" />
      {label}
    </span>
  );
}
