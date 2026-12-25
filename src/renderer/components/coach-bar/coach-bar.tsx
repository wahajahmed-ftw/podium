import { useEffect, useState } from 'react';

/**
 * The coaching wait's curve, in % after `t` ms when coaching usually takes `n` ms: fast to 70 % by a quarter
 * of n, then a crawl toward 95 % that never claims to be done. Only the coach.done event fills the bar.
 */
export function coachProgress(t: number, n: number): number {
  const fast = 0.25 * n;
  return t <= fast ? 70 * (1 - (1 - t / fast) ** 3) : 95 - 25 * Math.exp(-(t - fast) / (0.3 * n));
}

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Claude's coaching wait (Processing's last step, the report's re-run): a thin jade bar, no % shown, and the usual time. */
export function CoachBar({ typicalMs, done = false, title }: { typicalMs: number; done?: boolean; title?: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - start), 100);
    return () => clearInterval(timer);
  }, []);
  // Reduced motion: a static bar (indeterminate to a screen reader) and the same words.
  const pct = done ? 100 : still() ? undefined : coachProgress(elapsed, typicalMs);
  return (
    <div className="coach-bar">
      <div role="progressbar" aria-label="Claude’s review of your speech" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct && Math.round(pct)} className="bar">
        <span className={pct === undefined ? 'still' : undefined} style={pct === undefined ? undefined : { width: `${pct}%` }} />
      </div>
      <div aria-live="polite" className="coach-bar-text">
        {title && <span className="title">{title}</span>}
        <span className="hint small">{elapsed > 2 * typicalMs ? 'Taking longer than usual…' : `Usually about ${Math.round(typicalMs / 1000)} s`}</span>
      </div>
    </div>
  );
}
