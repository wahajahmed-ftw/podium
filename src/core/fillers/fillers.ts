import { FILLER_BAND_EDGES } from '../thresholds/thresholds';

/** Deterministic fillers: the headline count. Context-sensitive ones ("like", "you know"…) are Claude's. */
const FILLER = /^(u+m+|u+h+|e+r+m*|a+h+|h+m+|m+m+)$/;

export type FillerKind = 'filler' | 'repetition';
export interface FillerHit {
  wordId: number;
  kind: FillerKind;
}
export type Band = 'good' | 'ok' | 'flag';

/** Lowercase, with punctuation (including CrisperWhisper's `[um]` brackets) stripped. */
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

export const isFillerToken = (text: string): boolean => FILLER.test(bare(text));

/** Filler tokens, plus the same word twice in a row ("the the", "I I"); "um um" is two fillers, not a repetition. */
export function findFillers(words: { id: number; text: string }[]): FillerHit[] {
  const hits: FillerHit[] = [];
  let previous = '';
  for (const w of words) {
    const token = bare(w.text);
    if (FILLER.test(token)) hits.push({ wordId: w.id, kind: 'filler' });
    else if (token && token === previous) hits.push({ wordId: w.id, kind: 'repetition' });
    previous = token;
  }
  return hits;
}

export const fillerBand = (perMin: number): Band => (perMin < FILLER_BAND_EDGES.good ? 'good' : perMin <= FILLER_BAND_EDGES.flag ? 'ok' : 'flag');

export function fillerMetrics(words: { id: number; text: string }[], durationMs: number) {
  const hits = findFillers(words);
  const perMin = hits.length / (durationMs / 60_000);
  return { count: hits.length, perMin, band: fillerBand(perMin), hits };
}
export type FillerMetrics = ReturnType<typeof fillerMetrics>;
