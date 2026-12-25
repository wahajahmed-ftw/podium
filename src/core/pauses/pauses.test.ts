import { describe, expect, it } from 'vitest';
import { noiseFloor, pauseKind, pauseMetrics } from './pauses';

const HOP = 50;
const LOUD = 0.2;
const QUIET = 0.001;
/** RMS frames for `ms` of audio: loud everywhere except inside the given [startMs, endMs) spans, which get `level`. */
function rms(ms: number, spans: [number, number, number?][]): { rmsHopMs: number; rms: number[] } {
  const frames = Array.from({ length: ms / HOP }, (_, i) => {
    const span = spans.find(([s, e]) => i * HOP >= s && (i + 1) * HOP <= e);
    return span ? (span[2] ?? QUIET) : LOUD;
  });
  return { rmsHopMs: HOP, rms: frames };
}
const word = (id: number, text: string, startMs: number, endMs: number) => ({ id, text, startMs, endMs });

describe('noiseFloor: the 10th percentile of RMS (nearest rank)', () => {
  it('is the 2nd smallest of 20 frames, whatever their order', () => {
    const values = [9, 3, 14, 1, 20, 7, 2, 18, 11, 5, 16, 4, 13, 8, 19, 6, 12, 10, 17, 15].map((v) => v / 1000);
    expect(noiseFloor(values)).toBe(0.002);
  });
  it('is the smallest of 10 frames, and 0 for none', () => {
    expect(noiseFloor([5, 4, 3, 2, 9, 9, 9, 9, 9, 9])).toBe(2);
    expect(noiseFloor([])).toBe(0);
  });
});

describe('pauseKind', () => {
  it.each([
    [299, true, undefined],
    [299, false, undefined],
    [300, true, 'natural'],
    [300, false, 'natural'],
    [999, false, 'natural'],
    [1000, true, 'beat'],
    [1000, false, 'hesitation'],
    [1999, true, 'beat'],
    [1999, false, 'hesitation'],
    [2000, true, 'long-pause'],
    [2000, false, 'long-hesitation'],
  ])('a %s ms gap (sentence end: %s) is %s', (gap, sentenceEnd, kind) => expect(pauseKind(gap, sentenceEnd)).toBe(kind));
});

describe('pauseMetrics', () => {
  it('a gap after . ? or ! is at a sentence end; after a comma it is mid-sentence', () => {
    const words = [word(0, 'Done.', 0, 1000), word(1, 'Really?', 2500, 3000), word(2, 'Wow!', 4500, 5000), word(3, 'so,', 6500, 7000), word(4, 'end', 8500, 9000)];
    const m = pauseMetrics(words, rms(10_000, [[1000, 2500], [3000, 4500], [5000, 6500], [7000, 8500]]));
    expect(m.pauses.map((p) => p.kind)).toEqual(['beat', 'beat', 'beat', 'hesitation']);
    expect(m.pauses[3]).toEqual({ afterWordId: 3, startMs: 7000, endMs: 8500, kind: 'hesitation' });
  });

  it('a mumbled, untranscribed word in a gap is not silence, so it is not a pause', () => {
    const words = [word(0, 'and', 0, 1000), word(1, 'then', 2500, 3000)];
    expect(pauseMetrics(words, rms(6000, [[3000, 6000]])).pauses).toEqual([]); // silence after the speech sets the noise floor
  });

  it('confirms a gap when at least 80% of the RMS frames fully inside it are quiet', () => {
    const words = [word(0, 'and', 0, 1000), word(1, 'then', 1500, 2000)]; // 10 frames: 1000, 1050 … 1450
    expect(pauseMetrics(words, rms(3000, [[1000, 1400]])).pauses).toHaveLength(1); // 8 of 10 quiet
    expect(pauseMetrics(words, rms(3000, [[1000, 1350]])).pauses).toEqual([]); // 7 of 10
  });

  it('only frames wholly inside the gap count: the frames under the neighbouring words are not looked at', () => {
    // Gap 1010–1490: frames 1050 … 1400 (8) are inside and 7 are quiet (88%). Counting the loud frames at 1000 and 1450,
    // which straddle the words, would make it 7 of 9 or 10 (under 80%).
    const words = [word(0, 'and', 0, 1010), word(1, 'then', 1490, 2000)];
    expect(pauseMetrics(words, rms(3000, [[1050, 1400]])).pauses).toHaveLength(1);
  });

  it('quiet means below max(0.02, 3 × noise floor)', () => {
    const words = [word(0, 'and', 0, 1000), word(1, 'then', 1500, 2000)];
    const gapAt = (level: number, floor: number) => {
      const r = rms(3000, [[1000, 1500, level]]);
      r.rms = r.rms.map((v, i) => (i >= 40 ? floor : v)); // the last 20 of 60 frames set the noise floor
      return pauseMetrics(words, r);
    };
    expect(gapAt(0.025, 0.002).pauses).toEqual([]); // floor 0.002 → bar 0.02, and 0.025 is not under it
    expect(gapAt(0.025, 0.01).pauses).toHaveLength(1); // floor 0.01 → bar 0.03
    expect(gapAt(0.019, 0.002).pauses).toHaveLength(1);
    expect(gapAt(0.025, 0.01).quietBelow).toBeCloseTo(0.03, 10);
  });

  it('counts long pauses (≥ 2 s, at a sentence end or not)', () => {
    const words = [word(0, 'one.', 0, 500), word(1, 'two', 2500, 3000), word(2, 'three', 5000, 5500), word(3, 'four', 6000, 6500)];
    const m = pauseMetrics(words, rms(7000, [[500, 2500], [3000, 5000], [5500, 6000]]));
    expect(m.pauses.map((p) => p.kind)).toEqual(['long-pause', 'long-hesitation', 'natural']);
    expect(m.longCount).toBe(2);
  });

  it('a hesitation cluster is hesitation pauses, fillers and repetitions chained within 1.5 s of each other; one alone is not a cluster', () => {
    const words = [
      word(0, 'the', 0, 300),
      word(1, '[um]', 300, 600), // filler 300–600, then a quiet 1.5 s pause 600–2100
      word(2, 'the', 2100, 2400), // after 'um', so not a repetition
      word(3, 'the', 2400, 2700), // repetition 2400–2700
      word(4, 'team', 2700, 3000), // then 1.2 s of mumbling: no pause
      word(5, 'uh', 4200, 4400), // exactly 1500 ms after the repetition → joins
      word(6, 'fine', 4400, 4700), // then 1.2 s of mumbling
      word(7, 'um', 5901, 6100), // 1501 ms after 'uh' → its own single event: not a cluster
    ];
    const m = pauseMetrics(words, rms(7000, [[600, 2100]]));
    expect(m.pauses.map((p) => [p.startMs, p.endMs])).toEqual([[600, 2100]]);
    expect(m.clusters).toEqual([{ startMs: 300, endMs: 4400, events: 4 }]);
  });

  it('only hesitation pauses join a cluster: a sentence-end beat, a long pause there and a natural pause next to a filler do not', () => {
    const words = [
      word(0, 'Done.', 0, 500), // then a 1.2 s beat
      word(1, 'um', 1700, 1900), // filler, then a 0.5 s natural pause
      word(2, 'so', 2400, 2600),
      word(3, 'that.', 2600, 3000), // then a 2.2 s long pause
      word(4, 'uh', 5200, 5400),
      word(5, 'fine', 5400, 5600), // then a 2.1 s long hesitation, which does join
      word(6, 'um', 7700, 7900),
    ];
    const m = pauseMetrics(words, rms(9000, [[500, 1700], [1900, 2400], [3000, 5200], [5600, 7700], [7900, 9000]]));
    expect(m.pauses.map((p) => p.kind)).toEqual(['beat', 'natural', 'long-pause', 'long-hesitation']);
    expect(m.clusters).toEqual([{ startMs: 5200, endMs: 7900, events: 3 }]);
  });

  it('keeps separate clusters apart when more than 1.5 s lies between them', () => {
    const words = [word(0, 'um', 0, 200), word(1, 'uh', 200, 400), word(2, 'er', 1901, 2100), word(3, 'erm', 2100, 2300), word(4, 'fine', 2300, 2500)];
    expect(pauseMetrics(words, rms(3000, [[2500, 3000]])).clusters).toEqual([
      { startMs: 0, endMs: 400, events: 2 },
      { startMs: 1901, endMs: 2300, events: 2 },
    ]);
  });
});
