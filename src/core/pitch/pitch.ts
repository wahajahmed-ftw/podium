import { PITCH } from '../thresholds/thresholds';

/** pYIN f0 frame i is at i·hop ms; null when unvoiced. */
export interface F0 {
  f0HopMs: number;
  f0: (number | null)[];
}
export type PitchBand = 'flat' | 'varied' | 'very-varied';

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** 12·log2(f0/median) per frame; null for unvoiced frames and for octave errors (beyond ±12 st). */
export function semitones(f0: (number | null)[]): (number | null)[] {
  const voiced = f0.filter((v): v is number => v !== null && v > 0);
  if (!voiced.length) return f0.map(() => null);
  const m = median(voiced);
  return f0.map((v) => {
    if (v === null || v <= 0) return null;
    const st = 12 * Math.log2(v / m);
    return Math.abs(st) > PITCH.octaveErrorSt ? null : st;
  });
}

export const pitchBand = (sdSt: number): PitchBand => (sdSt < PITCH.flatBelowSt ? 'flat' : sdSt <= PITCH.veryVariedAboveSt ? 'varied' : 'very-varied');

/** Null when there are not two voiced frames to measure. */
export function pitchMetrics({ f0HopMs: hop, f0 }: F0) {
  const st = semitones(f0);
  // Prefix sums of kept-frame count, sum and sum of squares: any window's SD in O(1).
  const n = st.length;
  const [cnt, sum, sq] = [new Float64Array(n + 1), new Float64Array(n + 1), new Float64Array(n + 1)];
  st.forEach((v, i) => {
    cnt[i + 1] = cnt[i] + (v === null ? 0 : 1);
    sum[i + 1] = sum[i] + (v ?? 0);
    sq[i + 1] = sq[i] + (v ?? 0) ** 2;
  });
  const sd = (a: number, b: number) => {
    const k = cnt[b] - cnt[a];
    const mean = (sum[b] - sum[a]) / k;
    return Math.sqrt(Math.max(0, (sq[b] - sq[a]) / k - mean * mean));
  };
  if (cnt[n] < 2) return null;
  const sdSt = sd(0, n);

  // Flat stretches: the union of 5 s windows (every frame offset) with SD < 1.5 st and ≥ 60% voiced, trimmed to voiced frames.
  const w = Math.round(PITCH.flatWindowMs / hop);
  const runs: [number, number][] = []; // frame ranges [from, to)
  for (let i = 0; i + w <= n; i++) {
    if ((cnt[i + w] - cnt[i]) / w < PITCH.flatWindowMinVoiced || sd(i, i + w) >= PITCH.flatWindowSdBelowSt) continue;
    const last = runs.at(-1);
    if (last && i <= last[1]) last[1] = i + w;
    else runs.push([i, i + w]);
  }
  const flatStretches = runs.map(([from, to]) => {
    while (st[from] === null) from++;
    while (st[to - 1] === null) to--;
    return { startMs: from * hop, endMs: to * hop };
  });
  return { sdSt, band: pitchBand(sdSt), flatStretches };
}
export type PitchMetrics = NonNullable<ReturnType<typeof pitchMetrics>>;
