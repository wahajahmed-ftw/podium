import { findFillers, type Band } from '../fillers/fillers';
import { PACE } from '../thresholds/thresholds';

interface TimedWord {
  id: number;
  text: string;
  startMs: number;
  endMs: number;
}

export const paceBand = (wpm: number): Band =>
  wpm >= PACE.good[0] && wpm <= PACE.good[1] ? 'good' : wpm >= PACE.ok[0] && wpm <= PACE.ok[1] ? 'ok' : 'flag';

/** WPM = non-filler words (the headline fillers and repetitions excluded) ÷ speaking minutes. */
export function paceMetrics(words: TimedWord[], durationMs: number) {
  const fillerIds = new Set(findFillers(words).map((h) => h.wordId));
  const spoken = words.filter((w) => !fillerIds.has(w.id));
  const speakingMs = words.length ? words.at(-1)!.endMs - words[0].startMs : 0;
  const wpm = speakingMs > 0 ? (spoken.length * 60_000) / speakingMs : 0;
  // Per-15 s buckets over the recording; a leftover under 15 s joins the last bucket.
  const size = PACE.sparklineBucketMs;
  const buckets = Math.max(1, Math.floor(durationMs / size));
  const counts = new Array<number>(buckets).fill(0);
  for (const w of spoken) counts[Math.min(buckets - 1, Math.floor(w.startMs / size))]++;
  const series = counts.map((n, i) => (n * 60_000) / (i === buckets - 1 ? Math.max(size, durationMs - i * size) : size));
  const firstWordMs = words.length ? words[0].startMs : null;
  return { wpm, band: paceBand(wpm), speakingMs, series, slowStart: firstWordMs !== null && firstWordMs > PACE.slowStartMs, firstWordMs };
}
export type PaceMetrics = ReturnType<typeof paceMetrics>;
