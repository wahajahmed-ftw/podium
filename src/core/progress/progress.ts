import type { FocusKey, ReportMetrics } from '../local-report/local-report';
import type { Scores } from '../scores/scores';

/** The headline numbers of one speech: the `sessions` columns copied out of metrics.json. */
export interface Headline {
  wpm: number;
  fillersPerMin: number;
  /** Null when pitch could not be measured. */
  pitchSdSt: number | null;
  /** Null when the camera was off. */
  eyeContactPct: number | null;
}
export const headline = (m: ReportMetrics): Headline => ({
  wpm: m.pace.wpm,
  fillersPerMin: m.fillers.perMin,
  pitchSdSt: m.pitch?.sdSt ?? null,
  eyeContactPct: m.face?.eyeContactPct ?? null,
});

/** One session as History's progress reads it; a headline value is null when not measured. */
export interface ProgressRow {
  createdAt: number;
  status: string;
  wpm: number | null;
  fillersPerMin: number | null;
  pitchSdSt: number | null;
  eyeContactPct: number | null;
  nextFocus: FocusKey | null;
  /** scores_json; null when nothing was measured. */
  scores: Scores | null;
}

/** A finished report that counts: analysed, and not too short or silent (whose next focus is too_short). */
const counted = (r: Pick<ProgressRow, 'status' | 'nextFocus'>) => r.status === 'local_ready' && r.nextFocus !== 'too_short';

const TREND_SESSIONS = 14;
const FOCUS_SESSIONS = 10;

/** The Mac's local calendar day: noon of it, so stepping a day back never lands on the wrong side of a DST change. */
const localDay = (ms: number) => new Date(ms).setHours(12, 0, 0, 0);
const dayBefore = (day: number) => {
  const d = new Date(day);
  d.setDate(d.getDate() - 1);
  return d.setHours(12, 0, 0, 0);
};

/** Consecutive local days with at least one finished report that counts, ending today or, when today has none yet, yesterday. */
export function streak(rows: Pick<ProgressRow, 'createdAt' | 'status' | 'nextFocus'>[], now: number): number {
  const days = new Set(rows.filter(counted).map((r) => localDay(r.createdAt)));
  let day = localDay(now);
  if (!days.has(day)) day = dayBefore(day);
  let n = 0;
  for (; days.has(day); day = dayBefore(day)) n++;
  return n;
}

export interface Trends {
  /** How many sessions the window holds (at most 14). */
  sessions: number;
  /** Oldest first. Eye contact has one value per camera session in the window, pitch one per session where it was measured. */
  wpm: number[];
  fillersPerMin: number[];
  pitchSdSt: number[];
  eyeContactPct: number[];
  /** Oldest first, one value per session in the window that has that score (overall and Claude's only once coached). */
  scores: Record<TrendScore, number[]>;
}
export const TREND_SCORES = ['overall', 'delivery', 'voice', 'vocabulary', 'content', 'focus', 'structure'] as const;
export type TrendScore = (typeof TREND_SCORES)[number];
/** The last 14 sessions with metrics (`rows` newest first); too-short, silent, abandoned and failed sessions have none. */
export function trends(rows: ProgressRow[]): Trends {
  const window = rows
    .filter((r) => counted(r) && r.wpm !== null)
    .slice(0, TREND_SESSIONS)
    .reverse();
  const series = (key: keyof Headline) => window.flatMap((r) => (r[key] === null ? [] : [r[key]]));
  const scores = Object.fromEntries(TREND_SCORES.map((k) => [k, window.flatMap((r) => (r.scores?.[k] === undefined ? [] : [r.scores[k]]))])) as Trends['scores'];
  return { sessions: window.length, wpm: series('wpm'), fillersPerMin: series('fillersPerMin'), pitchSdSt: series('pitchSdSt'), eyeContactPct: series('eyeContactPct'), scores };
}

export interface WorkOnNext {
  key: FocusKey;
  /** It was the next focus in `count` of the last `of` sessions that had one. */
  count: number;
  of: number;
}
/** The most common next focus in the last 10 sessions that have one (`rows` newest first); a tie goes to the most recent. Too short is never one. */
export function workOnNext(rows: Pick<ProgressRow, 'nextFocus'>[]): WorkOnNext | null {
  const keys = rows.flatMap((r) => (r.nextFocus && r.nextFocus !== 'too_short' ? [r.nextFocus] : [])).slice(0, FOCUS_SESSIONS);
  const counts = new Map<FocusKey, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  let best: WorkOnNext | null = null;
  // Map order is first-seen order, newest first, so only a strictly higher count displaces a more recent key.
  for (const [key, count] of counts) if (!best || count > best.count) best = { key, count, of: keys.length };
  return best;
}

export interface ProgressSummary {
  streak: number;
  trends: Trends;
  workOnNext: WorkOnNext | null;
}
/** progress.summary from every session, newest first. */
export const progressSummary = (rows: ProgressRow[], now: number): ProgressSummary => ({ streak: streak(rows, now), trends: trends(rows), workOnNext: workOnNext(rows) });

type Compared = Headline & { overall?: number };
/** Retry's line: the overall alone when both attempts have one; otherwise each measure both have. */
export function compareAttempts(before: Compared, after: Compared): { metric: keyof Compared; before: number; after: number }[] {
  if (before.overall !== undefined && after.overall !== undefined) return [{ metric: 'overall', before: before.overall, after: after.overall }];
  return (['fillersPerMin', 'wpm', 'pitchSdSt', 'eyeContactPct'] as const).flatMap((metric) => {
    const [b, a] = [before[metric], after[metric]];
    return b === null || a === null ? [] : [{ metric, before: b, after: a }];
  });
}
