import { findFillers } from '../fillers/fillers';
import { PAUSES } from '../thresholds/thresholds';

interface TimedWord {
  id: number;
  text: string;
  startMs: number;
  endMs: number;
}
/** RMS frame i covers [i·hop, (i+1)·hop) ms. */
export interface Rms {
  rmsHopMs: number;
  rms: number[];
}
export type PauseKind = 'natural' | 'beat' | 'long-pause' | 'hesitation' | 'long-hesitation';
export interface Pause {
  afterWordId: number;
  startMs: number;
  endMs: number;
  kind: PauseKind;
}

export const SENTENCE_END = /[.?!]$/;
const LONG: PauseKind[] = ['long-pause', 'long-hesitation'];
const HESITATION: PauseKind[] = ['hesitation', 'long-hesitation'];

/** The noise floor: the 10th percentile of RMS over the whole recording (nearest rank). */
export function noiseFloor(rms: number[]): number {
  if (!rms.length) return 0;
  const sorted = [...rms].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((PAUSES.noiseFloorPercentile / 100) * sorted.length) - 1)];
}

/** Undefined for a gap under 0.3 s. */
export function pauseKind(gapMs: number, sentenceEnd: boolean): PauseKind | undefined {
  if (gapMs < PAUSES.minMs) return undefined;
  if (gapMs < PAUSES.shortMs) return 'natural';
  if (gapMs < PAUSES.longMs) return sentenceEnd ? 'beat' : 'hesitation';
  return sentenceEnd ? 'long-pause' : 'long-hesitation';
}

/** Gaps between words, kept as pauses only when the RMS says they were quiet (so a mumbled, untranscribed word is not silence). */
export function pauseMetrics(words: TimedWord[], { rmsHopMs: hop, rms }: Rms) {
  const quietBelow = Math.max(PAUSES.quietRmsMin, PAUSES.noiseFloorFactor * noiseFloor(rms));
  const pauses: Pause[] = [];
  for (let i = 1; i < words.length; i++) {
    const [prev, next] = [words[i - 1], words[i]];
    const kind = pauseKind(next.startMs - prev.endMs, SENTENCE_END.test(prev.text));
    if (!kind) continue;
    const frames = rms.slice(Math.ceil(prev.endMs / hop), Math.floor(next.startMs / hop)); // frames wholly inside the gap
    if (frames.length && frames.filter((v) => v < quietBelow).length / frames.length >= PAUSES.quietShare)
      pauses.push({ afterWordId: prev.id, startMs: prev.endMs, endMs: next.startMs, kind });
  }

  // Hesitation clusters: mid-sentence hesitation pauses, fillers and repetitions chained within 1.5 s of each other.
  // Beats and natural pauses never join.
  const byId = new Map(words.map((w) => [w.id, w]));
  const events = [...pauses.filter((p) => HESITATION.includes(p.kind)), ...findFillers(words).map((h) => byId.get(h.wordId)!)].sort((a, b) => a.startMs - b.startMs);
  const groups: { startMs: number; endMs: number; events: number }[] = [];
  for (const e of events) {
    const last = groups.at(-1);
    if (last && e.startMs - last.endMs <= PAUSES.clusterGapMs) {
      last.endMs = Math.max(last.endMs, e.endMs);
      last.events++;
    } else groups.push({ startMs: e.startMs, endMs: e.endMs, events: 1 });
  }
  return {
    noiseFloor: noiseFloor(rms),
    quietBelow,
    pauses,
    longCount: pauses.filter((p) => LONG.includes(p.kind)).length,
    clusters: groups.filter((g) => g.events > 1),
  };
}
export type PauseMetrics = ReturnType<typeof pauseMetrics>;
