import { aggregateUptime, dayLevel, formatUptime, uptimePercent, type DayBucket } from '@faro/core';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { dayLabel } from '../lib/format';

function describeDay(day: DayBucket): string {
  if (day.total === 0) return `${dayLabel(day.day)}: no data`;
  const failed = day.total - day.ok;
  const uptime = formatUptime(uptimePercent(day.ok, day.total));
  return `${dayLabel(day.day)}: ${uptime} uptime, ${failed} failed ${failed === 1 ? 'check' : 'checks'} of ${day.total}`;
}

/**
 * 90 slim bars, one per UTC day. Works with a mouse (hover), touch (tap) and keyboard
 * (focus the chart, then use the arrow keys); the selected day is also read out by screen readers.
 */
export function UptimeBar({ days, label }: { days: DayBucket[]; label: string }) {
  const [active, setActive] = useState<number | null>(null);
  const [tipLeft, setTipLeft] = useState(0);
  const barsRef = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(false);

  const problemDays = days.filter((day) => day.total > 0 && dayLevel(day) !== 'ok').length;
  const summary = `${label}. ${formatUptime(aggregateUptime(days))} over ${days.length} days, ${problemDays} ${
    problemDays === 1 ? 'day' : 'days'
  } with failed checks. Use the arrow keys to read each day.`;

  useLayoutEffect(() => {
    const container = barsRef.current;
    if (active === null || !container) return;
    const bar = container.children[active] as HTMLElement | undefined;
    if (!bar) return;
    const half = 100; // about half the tooltip width, so it never leaves the container
    const centre = bar.offsetLeft + bar.offsetWidth / 2;
    setTipLeft(Math.min(Math.max(centre, half), Math.max(half, container.clientWidth - half)));
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = days.length - 1;
    const moves: Record<string, (current: number | null) => number | null> = {
      ArrowLeft: (current) => Math.max(0, (current ?? last + 1) - 1),
      ArrowRight: (current) => Math.min(last, (current ?? -1) + 1),
      Home: () => 0,
      End: () => last,
      Escape: () => null,
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setActive(move);
  };

  return (
    <div className="bars-wrap">
      <div
        ref={barsRef}
        className="bars"
        role="group"
        tabIndex={0}
        aria-label={summary}
        onKeyDown={onKeyDown}
        onFocus={() => {
          hasFocus.current = true;
          setActive((current) => current ?? days.length - 1);
        }}
        onBlur={() => {
          hasFocus.current = false;
          setActive(null);
        }}
        onPointerLeave={() => {
          if (!hasFocus.current) setActive(null);
        }}
      >
        {days.map((day, index) => (
          <span
            key={day.day}
            className="bar"
            data-level={dayLevel(day)}
            data-active={index === active || undefined}
            onPointerEnter={() => setActive(index)}
          />
        ))}
      </div>
      {active !== null && days[active] && (
        <div className="tip" style={{ left: tipLeft }} aria-hidden="true">
          {describeDay(days[active]!)}
        </div>
      )}
      <span className="sr-only" role="status">
        {active !== null && days[active] ? describeDay(days[active]!) : ''}
      </span>
    </div>
  );
}
