import { percentile, type PublicMonitor } from '@faro/core';

const WIDTH = 132;
const HEIGHT = 34;
const PAD = 4;

/** Latency of the last checks. Failed checks are drawn as ticks on the baseline instead of as a number. */
export function Sparkline({ points, name }: { points: PublicMonitor['recent']; name: string }) {
  const good = points.filter((point) => point.ok && point.latencyMs !== null);
  if (points.length < 2 || good.length === 0) return <span className="spark spark--empty">collecting data</span>;

  const values = good.map((point) => point.latencyMs as number);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = (index: number) => PAD + (index / (points.length - 1)) * (WIDTH - 2 * PAD);
  const y = (value: number) => PAD + (1 - (max === min ? 0.5 : (value - min) / (max - min))) * (HEIGHT - 2 * PAD - 6);

  let path = '';
  let drawing = false;
  points.forEach((point, index) => {
    if (point.ok && point.latencyMs !== null) {
      path += `${drawing ? 'L' : 'M'}${x(index).toFixed(1)} ${y(point.latencyMs).toFixed(1)} `;
      drawing = true;
    } else {
      drawing = false; // a failed check breaks the line
    }
  });
  const failures = points.flatMap((point, index) => (point.ok ? [] : [index]));
  const label = `${name} latency over the last ${points.length} checks: median ${percentile(values, 50)} ms, highest ${max} ms, ${failures.length} failed.`;

  return (
    <svg className="spark" width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
      <path d={path} className="spark-line" fill="none" />
      {failures.map((index) => (
        <line key={index} x1={x(index)} x2={x(index)} y1={HEIGHT - 9} y2={HEIGHT - 2} className="spark-fail" />
      ))}
    </svg>
  );
}
