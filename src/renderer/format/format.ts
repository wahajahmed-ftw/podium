import type { FocusKey } from '@core/local-report/local-report';

// en-GB with a 24-hour clock.
const TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;

/** The Report header: "17 Nov, 10:42". */
export const reportDate = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', ...TIME });

/** A History row: "Today 10:42", "Yesterday", "15 Nov", or "15 Nov 2025" from another year; days are the Mac's local days. */
export function historyDate(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === new Date(now).toDateString()) return `Today ${d.toLocaleTimeString('en-GB', TIME)}`;
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  const year = d.getFullYear() === new Date(now).getFullYear() ? {} : ({ year: 'numeric' } as const);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...year });
}

/** A next focus in a few words: History's Next focus column and the Work on next card. */
export const FOCUS_LABEL: Record<FocusKey, string> = {
  too_short: 'Speaking for the full length',
  slow_start: 'Slow start',
  hesitation: 'Hesitation pauses mid-sentence',
  fillers: 'Silent beat, not “um”',
  pace_fast: 'Pace too fast',
  pace_slow: 'Pace too slow',
  monotone: 'Flat voice',
  eye_contact: 'Eye contact',
  framing: 'Framing',
};
