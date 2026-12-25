import { describe, expect, it } from 'vitest';
import { pitchBand, pitchMetrics, semitones } from './pitch';

const HOP = 10;
const hz = (st: number) => 100 * 2 ** (st / 12);
/** f0 frames (10 ms) from runs of [ms, semitones per frame | null]; a number[] alternates through its values. */
function f0(...runs: [number, number[] | null][]) {
  const frames: (number | null)[] = [];
  for (const [ms, sts] of runs) for (let i = 0; i < ms / HOP; i++) frames.push(sts ? hz(sts[i % sts.length]) : null);
  return { f0HopMs: HOP, f0: frames };
}

describe('semitones around the median', () => {
  it('converts voiced frames to 12·log2(f0/median) and keeps unvoiced frames null', () => {
    const st = semitones([100, 100, null, 200, 50, 100]);
    expect(st[0]).toBe(0);
    expect(st[2]).toBeNull();
    expect(st[3]).toBeCloseTo(12, 10);
    expect(st[4]).toBeCloseTo(-12, 10);
  });
  it('drops frames beyond ±12 st as octave errors, and keeps those just inside', () => {
    const st = semitones([100, 100, 100, 100, 199, 201, 51, 49, 400]);
    expect(st.slice(4).map((v) => v !== null)).toEqual([true, false, true, false, false]);
  });
});

describe('pitchBand (< 2.0 flat, 2.0–4.0 varied, > 4.0 very varied)', () => {
  it.each([
    [1.99, 'flat'],
    [2, 'varied'],
    [4, 'varied'],
    [4.01, 'very-varied'],
  ])('%s st is %s', (sd, band) => expect(pitchBand(sd)).toBe(band));
});

describe('pitchMetrics', () => {
  it('variation is the SD of semitones, and an octave error does not inflate it', () => {
    const clean = f0([10_000, [-3, 3]]);
    expect(pitchMetrics(clean)!.sdSt).toBeCloseTo(3, 6);
    const withError = { ...clean, f0: [...clean.f0, 400, 25] }; // +24 and −24 st
    expect(pitchMetrics(withError)!.sdSt).toBeCloseTo(3, 6);
    expect(pitchMetrics(withError)!.band).toBe('varied');
  });

  it('is unavailable (null) without at least two voiced frames', () => {
    expect(pitchMetrics(f0([5000, null]))).toBeNull();
    expect(pitchMetrics({ f0HopMs: HOP, f0: [null, 120, null] })).toBeNull();
  });

  it('a flat stretch is a 5 s window with SD under 1.5 st; the window edges are exact', () => {
    // Varied (±6) speech, then exactly 5 s alternating ±1.49 st from 5000 ms, then varied again:
    // a window shifted one frame either way takes in a ±6 frame and is no longer flat.
    expect(pitchMetrics(f0([5000, [-6, 6]], [5000, [-1.49, 1.49]], [5000, [-6, 6]]))!.flatStretches).toEqual([{ startMs: 5000, endMs: 10_000 }]);
    expect(pitchMetrics(f0([5000, [-6, 6]], [5000, [-1.51, 1.51]], [5000, [-6, 6]]))!.flatStretches).toEqual([]);
  });

  it('a flat window needs at least 60% voiced frames; the moment starts and ends on voiced frames', () => {
    // 3 s of monotone voice inside silence: windows starting 4000–6000 ms are exactly 60% voiced.
    expect(pitchMetrics(f0([6000, null], [3000, [0.5, -0.5]], [6000, null]))!.flatStretches).toEqual([{ startMs: 6000, endMs: 9000 }]);
    expect(pitchMetrics(f0([6000, null], [2990, [0.5, -0.5]], [6000, null]))!.flatStretches).toEqual([]);
  });

  it('every flat window along one run makes one stretch; runs with no flat window between them stay separate', () => {
    const m = pitchMetrics(f0([5000, [0.2, -0.2]], [5000, null], [5000, [0.2, -0.2]]))!;
    expect(m.flatStretches).toEqual([
      { startMs: 0, endMs: 5000 },
      { startMs: 10_000, endMs: 15_000 },
    ]);
  });
});
