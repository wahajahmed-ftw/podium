/** A line of values (the pace every 15 s) over an optional shaded good band; the numbers are in the label for screen readers. */
export function Sparkline({ values, label, band }: { values: number[]; label: string; band?: readonly number[] }) {
  const [w, h] = [280, 64];
  const max = Math.max(1, ...values, band?.[1] ?? 0) * 1.15;
  const y = (v: number) => h - (v / max) * h;
  const x = (i: number) => (values.length > 1 ? (i * w) / (values.length - 1) : w / 2);
  const points = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  return (
    <svg className="sparkline" role="img" aria-label={label} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      {band && <rect className="band" x="0" y={y(band[1])} width={w} height={y(band[0]) - y(band[1])} />}
      <polyline points={points} fill="none" strokeWidth="3" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
