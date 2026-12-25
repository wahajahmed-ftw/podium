import type { FaceMetrics, Framing } from '../face-metrics/face-metrics';
import type { FillerMetrics } from '../fillers/fillers';
import type { PaceMetrics } from '../pace/pace';
import { SENTENCE_END, type PauseMetrics } from '../pauses/pauses';
import type { PitchMetrics } from '../pitch/pitch';
import { FACE, PACE, TOO_SHORT_MS } from '../thresholds/thresholds';

/** Bump when a rule or a template sentence here changes: the localReport stage's cache key carries it. */
export const LOCAL_REPORT_VERSION = 2; // 2: eye_contact and framing
const MAX_FIXES = 3;
const MAX_EVIDENCE = 3; // per point, as in Claude's schema
const MAX_QUOTE_WORDS = 20;

interface TimedWord {
  id: number;
  text: string;
  startMs: number;
  endMs: number;
}
/** The metrics the composer reads (shared's Metrics fits). Null pauses or pitch = not measured, never good or bad. */
export interface ReportMetrics {
  durationMs: number;
  fillers: FillerMetrics;
  pace: PaceMetrics;
  pauses: PauseMetrics | null;
  pitch: PitchMetrics | null;
  /** Null or absent when the camera was off (or its data failed): eye contact and framing are then skipped. */
  face?: FaceMetrics | null;
}
/** An inclusive word-id range: the UI quotes those exact words and replays from the first one's start. */
export interface Evidence {
  startWordId: number;
  endWordId: number;
}
/** Ladder keys, with pace split by direction as in the focusKey enum. */
export type FocusKey = 'too_short' | 'slow_start' | 'hesitation' | 'fillers' | 'pace_fast' | 'pace_slow' | 'monotone' | 'eye_contact' | 'framing';
export type StrengthKey = 'quick_start' | 'beats' | 'few_fillers' | 'steady_pace';
export interface Point<K extends string> {
  key: K;
  title: string;
  detail: string;
  evidence: Evidence[];
}
export interface Fix extends Point<FocusKey> {
  tryThis: string;
}
/** local-report.json: tier 1, made on this Mac from template sentences only. */
export interface LocalReport {
  strength: Point<StrengthKey> | null;
  /** At most 3, in ladder order. */
  fixes: Fix[];
  nextFocus: { key: FocusKey; drill: string } | null;
}

const DRILL: Record<FocusKey, string> = {
  too_short: 'Speak for the full minute.',
  slow_start: 'Start speaking within 3 seconds.',
  hesitation: 'Finish each sentence before you pause.',
  fillers: 'Replace "um" with a silent beat.',
  pace_fast: 'Slow down: one breath per sentence.',
  pace_slow: `Keep the pace up: aim for ${PACE.good[0]}–${PACE.good[1]} words a minute.`,
  monotone: 'Stress one key word in every sentence.',
  eye_contact: 'Say each new point to the lens.',
  framing: 'Set up centred under the lens and stay there.',
};
/** Where they drifted from their calibration position (the mirrored view they see): what happened, and what to try. */
const FRAMING: Record<Exclude<Framing, 'centred'>, [string, string]> = {
  low: ['Your face sat lower in the frame than when you calibrated.', 'Sit up tall, or raise the screen so the lens is at eye level.'],
  high: ['Your face sat higher in the frame than when you calibrated.', 'Lower the screen a little so the lens is at eye level.'],
  left: ['You drifted to your left of where you calibrated.', 'Sit square to the screen, centred under the lens.'],
  right: ['You drifted to your right of where you calibrated.', 'Sit square to the screen, centred under the lens.'],
  'too-close': ['You leaned in closer than when you calibrated.', 'Sit back to about an arm’s length from the screen.'],
  'too-far': ['You sat further back than when you calibrated.', 'Move a little closer, with your head and shoulders in view.'],
};

const times = (n: number) => (n === 1 ? 'once' : `${n} times`);
const secs = (ms: number) => (ms / 1000).toFixed(1);
/** Words' range, capped at 20 words from the start (or, with `tail`, from the end). */
const quote = (ws: TimedWord[], tail = false): Evidence | null => {
  const kept = tail ? ws.slice(-MAX_QUOTE_WORDS) : ws.slice(0, MAX_QUOTE_WORDS);
  return kept.length ? { startWordId: kept[0].id, endWordId: kept.at(-1)!.id } : null;
};
/** The words a time span touches, inclusive at both ends, so a pause brings the words either side of it. */
const during = (ws: TimedWord[], startMs: number, endMs: number) => ws.filter((w) => w.endMs >= startMs && w.startMs <= endMs);
function sentences(ws: TimedWord[]): TimedWord[][] {
  const out: TimedWord[][] = [[]];
  for (const w of ws) {
    out.at(-1)!.push(w);
    if (SENTENCE_END.test(w.text)) out.push([]);
  }
  return out.filter((s) => s.length);
}
/** The words starting in each pace sparkline bucket, assigned exactly as pace counts them. */
const buckets = (ws: TimedWord[], pace: PaceMetrics) =>
  pace.series
    .map((wpm, i) => ({ wpm, ws: ws.filter((w) => Math.min(pace.series.length - 1, Math.floor(w.startMs / PACE.sparklineBucketMs)) === i) }))
    .filter((b) => b.ws.length);

// Evidence may be null or undefined (e.g. no bucket with words): either way there is nothing to quote, so it is dropped.
const point = <K extends string>(key: K, title: string, detail: string, evidence: (Evidence | null | undefined)[]): Point<K> | null => {
  const kept = evidence.filter((e): e is Evidence => e != null).slice(0, MAX_EVIDENCE);
  return kept.length ? { key, title, detail, evidence: kept } : null;
};
const fix = (key: FocusKey, title: string, detail: string, tryThis: string, evidence: (Evidence | null | undefined)[]): Fix | null => {
  const p = point(key, title, detail, evidence);
  return p && { ...p, tryThis };
};

type Rule<T> = (ws: TimedWord[], m: ReportMetrics) => T | null;

/** The priority ladder. A rule with nothing to quote gives no fix, and the next rung gets its place. */
const LADDER: Rule<Fix>[] = [
  (ws, { pace }) =>
    pace.slowStart && pace.firstWordMs !== null
      ? fix('slow_start', 'Slow start', `Your first word came ${secs(pace.firstWordMs)} s in.`, 'Open with your point in the first breath, then explain it.', [
          quote(sentences(ws)[0] ?? []),
        ])
      : null,
  (ws, { pauses }) =>
    pauses?.clusters.length
      ? fix(
          'hesitation',
          'Hesitation mid-sentence',
          `You stalled mid-sentence ${times(pauses.clusters.length)}: pauses, fillers or repeated words close together.`,
          'Pause silently instead of saying "um". A one-second silence sounds deliberate.',
          pauses.clusters.map((c) => {
            // One word before: a cluster opening on a repetition starts at its second "I", and the quote should show both.
            const span = during(ws, c.startMs, c.endMs);
            const from = ws.indexOf(span[0]);
            return quote(ws.slice(Math.max(0, from - 1), from + span.length));
          }),
        )
      : null,
  (ws, { fillers, pauses }) => {
    if (fillers.band !== 'flag') return null;
    const at = (id: number) => ws.findIndex((w) => w.id === id);
    // Fillers the hesitation fix (always above this one) already quotes are skipped, unless that leaves none.
    const inCluster = (i: number) => pauses?.clusters.some((c) => c.startMs <= ws[i].startMs && ws[i].endMs <= c.endMs);
    const all = fillers.hits.map((h) => at(h.wordId)).filter((i) => i >= 0);
    const fresh = all.filter((i) => !inCluster(i));
    return fix(
      'fillers',
      'Too many fillers',
      `${fillers.perMin.toFixed(1)} um/uh and repeated words a minute; over 4 is a lot.`,
      'When you feel an "um" coming, close your mouth and pause instead.',
      // A filler inside the previous quote (two words either side) shares it: "um um" is one quote, not two near-identical ones.
      (fresh.length ? fresh : all)
        .reduce<number[]>((kept, i) => (kept.length && i <= kept.at(-1)! + 2 ? kept : [...kept, i]), [])
        .map((i) => quote(ws.slice(Math.max(0, i - 2), i + 3))),
    );
  },
  (ws, { pace }) => {
    if (pace.band !== 'flag') return null;
    const fast = pace.wpm > PACE.ok[1];
    const extreme = buckets(ws, pace).sort((a, b) => (fast ? b.wpm - a.wpm : a.wpm - b.wpm))[0];
    const wpm = Math.round(pace.wpm);
    return fast
      ? fix('pace_fast', 'Too fast', `${wpm} words a minute, over ${PACE.ok[1]}. Your fastest 15 seconds:`, 'Pause at each full stop and let the point land.', [
          extreme && quote(extreme.ws),
        ])
      : fix(
          'pace_slow',
          'Too slow',
          `${wpm} words a minute, under ${PACE.ok[0]}. Your slowest 15 seconds:`,
          'Know your next point before you finish this one, so the gaps shrink.',
          [extreme && quote(extreme.ws)],
        );
  },
  (ws, { pitch }) =>
    pitch?.flatStretches.length
      ? fix(
          'monotone',
          'Flat voice',
          `Your pitch barely moved for 5 seconds or more, ${times(pitch.flatStretches.length)}.`,
          "Lift your voice on the key word of each point, like you're underlining it.",
          pitch.flatStretches.map((s) => quote(during(ws, s.startMs, s.endMs))),
        )
      : null,
  // Camera rungs: skipped without face data (camera off, or its stage failed).
  (ws, { face }) => {
    if (face?.eyeContactBand !== 'flag') return null;
    // Looking away to think, in a pause, is normal: quote the longest mid-sentence look-aways (all of them when none was mid-sentence).
    const mid = face.lookAways.filter((l) => !l.duringPause);
    const longest = [...(mid.length ? mid : face.lookAways)].sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs));
    return fix(
      'eye_contact',
      'Looking away',
      `You faced the camera ${face.eyeContactPct}% of the time you spoke; ${FACE.contactGoodPct}% or more is good. You looked away during:`,
      'Glance down to think if you need to, then find the lens again before you speak.',
      longest.map((l) => quote(during(ws, l.startMs, l.endMs))),
    );
  },
  (_, { face }) => {
    if (!face?.framing || face.framing === 'centred') return null;
    const [detail, tryThis] = FRAMING[face.framing];
    return { key: 'framing', title: 'Framing', detail, tryThis, evidence: [] }; // about the whole speech, so no quote
  },
];

/** Strength candidates in ladder order; only a good band counts, and the first with a quote wins a tie. */
const STRENGTHS: Rule<Point<StrengthKey>>[] = [
  (ws, { pace }) =>
    !pace.slowStart && pace.firstWordMs !== null
      ? point('quick_start', 'A quick start', `You were speaking within ${PACE.slowStartMs / 1000} seconds:`, [quote(sentences(ws)[0] ?? [])])
      : null,
  (ws, { pauses }) => {
    const beat = !pauses?.clusters.length && pauses?.pauses.find((p) => p.kind === 'beat');
    if (!beat) return null;
    const sentence = sentences(ws).find((s) => s.at(-1)!.id === beat.afterWordId) ?? [];
    return point('beats', 'Deliberate pauses', `You let a sentence land with ${secs(beat.endMs - beat.startMs)} s of silence instead of filling it:`, [
      quote(sentence, true),
    ]);
  },
  (ws, { fillers }) => {
    if (fillers.band !== 'good') return null;
    const ids = new Set(fillers.hits.map((h) => h.wordId));
    const clean = sentences(ws).filter((s) => !s.some((w) => ids.has(w.id)));
    const longest = clean.sort((a, b) => b.length - a.length)[0] ?? [];
    return point('few_fillers', 'Few fillers', `${fillers.perMin.toFixed(1)} um/uh and repeated words a minute. This sentence had none:`, [quote(longest)]);
  },
  (ws, { pace }) => {
    if (pace.band !== 'good') return null;
    const typical = buckets(ws, pace).sort((a, b) => Math.abs(a.wpm - pace.wpm) - Math.abs(b.wpm - pace.wpm))[0];
    return point('steady_pace', 'A comfortable pace', `${Math.round(pace.wpm)} words a minute, inside the ${PACE.good[0]}–${PACE.good[1]} band:`, [
      typical && quote(typical.ws),
    ]);
  },
];

const nonNull = <T>(v: T | null): v is T => v !== null;

/** Strength first, up to 3 fixes in ladder order, the next focus from the first fix. Template sentences only. */
export function composeLocalReport({ durationMs, words, metrics }: { durationMs: number; words: TimedWord[]; metrics: ReportMetrics | null }): LocalReport {
  // Nothing to measure: one fix that says why and no strength (a quote-less "too slow" would mislead).
  const only = (title: string, detail: string, tryThis: string): LocalReport => ({
    strength: null,
    fixes: [{ key: 'too_short', title, detail, tryThis, evidence: [] }],
    nextFocus: { key: 'too_short', drill: DRILL.too_short },
  });
  if (durationMs < TOO_SHORT_MS)
    return only(
      'Too short to analyse',
      `Speak for at least ${TOO_SHORT_MS / 1000} seconds to get a report.`,
      'Keep talking until the ring turns amber, even if you repeat your point.',
    );
  // A muted mic or the wrong input device records silence, which transcribes to no words.
  if (!words.length)
    return only(
      'No speech heard',
      'No words were heard in this recording. Check that your microphone is on and is the input device your Mac is using.',
      'Check the microphone status on the Setup screen and the input in System Settings › Sound, then try again.',
    );
  if (!metrics) throw new Error('No metrics to report on');
  const fixes = LADDER.map((rule) => rule(words, metrics))
    .filter(nonNull)
    .slice(0, MAX_FIXES);
  return {
    strength: STRENGTHS.map((rule) => rule(words, metrics)).find(nonNull) ?? null,
    fixes,
    nextFocus: fixes.length ? { key: fixes[0].key, drill: DRILL[fixes[0].key] } : null,
  };
}
