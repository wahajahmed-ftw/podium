export type Tone = 'calm' | 'amber' | 'red' | 'wrap-up';

const GRACE_MS = 5_000;

export const formatClock = (secs: number): string => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

/** Timing light: amber at 75%, red at 95%, then 5 s of "wrap up" after zero, then stop. */
export function ringState(elapsedMs: number, speechMs: number): { tone: Tone; label: string; fraction: number; stop: boolean } {
  if (elapsedMs >= speechMs) return { tone: 'wrap-up', label: 'Wrap up', fraction: 1, stop: elapsedMs >= speechMs + GRACE_MS };
  const fraction = elapsedMs / speechMs;
  const tone = fraction >= 0.95 ? 'red' : fraction >= 0.75 ? 'amber' : 'calm';
  return { tone, label: formatClock(Math.ceil((speechMs - elapsedMs) / 1000)), fraction, stop: false };
}

const R = 130;
const CIRCUMFERENCE = 2 * Math.PI * R;
const HINT: Record<Tone, string> = { calm: 'left', amber: 'Wrap up', red: 'Wrap up now', 'wrap-up': 'finish your sentence' };

/** The ring fills as time is spoken. */
export function TimerRing({ elapsedMs, speechMs }: { elapsedMs: number; speechMs: number }) {
  const { tone, label, fraction } = ringState(elapsedMs, speechMs);
  return (
    <div className={`timer-ring ${tone}`} role="timer" aria-label={tone === 'wrap-up' ? 'Time is up, wrap up' : `${label} left`}>
      <svg viewBox="0 0 300 300" aria-hidden="true">
        <circle className="track" cx="150" cy="150" r={R} />
        <circle className="progress" cx="150" cy="150" r={R} strokeDasharray={CIRCUMFERENCE} strokeDashoffset={CIRCUMFERENCE * (1 - fraction)} />
      </svg>
      <span className="face">
        <span className="label">{label}</span>
        <span className="ring-hint">{HINT[tone]}</span>
      </span>
    </div>
  );
}
