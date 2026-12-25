import { describe, expect, it } from 'vitest';
import { composeLocalReport, type ReportMetrics } from './local-report';

/** Words of `text`, one every `stepMs` from 500 ms, each 300 ms long; ids from 0. */
const say = (text: string, stepMs = 400) =>
  text.split(' ').map((t, id) => ({ id, text: t, startMs: 500 + id * stepMs, endMs: 500 + id * stepMs + 300 }));
// Three sentences: ids 0–8, 9–19 and 20–27.
const TEXT =
  'So dashboards hide the question you forgot to ask. The team looks at a chart and assumes it answers something. Then pick the number that would change it.';
const W = say(TEXT);

/** Everything measured and fine: a quick start, no fillers, no hesitation, a good pace and a varied pitch. */
const metrics = (over: Partial<ReportMetrics> = {}): ReportMetrics => ({
  durationMs: 60_000,
  fillers: { count: 0, perMin: 0, band: 'good', hits: [] },
  pace: { wpm: 140, band: 'good', speakingMs: 50_000, series: [140, 140, 140, 140], slowStart: false, firstWordMs: 500 },
  pauses: { noiseFloor: 0.001, quietBelow: 0.02, pauses: [], longCount: 0, clusters: [] },
  pitch: { sdSt: 2.5, band: 'varied', flatStretches: [] },
  ...over,
});
const compose = (m = metrics(), words = W) => composeLocalReport({ durationMs: m.durationMs, words, metrics: m });
const keys = (m: ReportMetrics) => compose(m).fixes.map((f) => f.key);

const slow = { ...metrics().pace, slowStart: true, firstWordMs: 4200 };
const cluster = (from: number, to: number) => ({ startMs: W[from].endMs, endMs: W[to].startMs, events: 2 });
const flagFillers = (...ids: number[]) => ({ count: ids.length, perMin: 6, band: 'flag' as const, hits: ids.map((wordId) => ({ wordId, kind: 'filler' as const })) });
const withPauses = (over: Partial<NonNullable<ReportMetrics['pauses']>>) => ({ ...metrics().pauses!, ...over });

describe('composeLocalReport: fixes', () => {
  it('follow the ladder and stop at three, and the next focus is the first one', () => {
    const everything = metrics({
      pace: { ...slow, wpm: 200, band: 'flag', series: [200, 200, 200, 200] },
      pauses: withPauses({ clusters: [cluster(3, 5)] }),
      fillers: flagFillers(12),
      pitch: { sdSt: 1.5, band: 'flat', flatStretches: [{ startMs: W[20].startMs, endMs: W[24].endMs }] },
    });
    expect(keys(everything)).toEqual(['slow_start', 'hesitation', 'fillers']);
    expect(compose(everything).nextFocus?.key).toBe('slow_start');
    // Without the first two, pace comes before monotone.
    const rest = { ...everything, pace: { ...everything.pace, slowStart: false, firstWordMs: 500 }, pauses: withPauses({}) };
    expect(keys(rest)).toEqual(['fillers', 'pace_fast', 'monotone']);
  });

  it('a missing metric (signal failed) is skipped, never counted as good or bad', () => {
    const noSignal = metrics({ pauses: null, pitch: null, pace: { ...slow, wpm: 80, band: 'flag', series: [80, 80, 80, 80] } });
    expect(keys(noSignal)).toEqual(['slow_start', 'pace_slow']);
    // No pauses is not "no hesitations": the strength is not the pauses one.
    expect(compose(metrics({ pauses: null, pace: slow })).strength?.key).toBe('few_fillers');
  });

  it('nothing to fix: no next focus', () => {
    expect(compose()).toMatchObject({ fixes: [], nextFocus: null });
  });

  it('hesitation quotes the words each cluster touches plus the one before (so "I I" shows both), at most three', () => {
    const clusters = [cluster(3, 5), cluster(10, 11), cluster(14, 15), cluster(22, 24)];
    const fix = compose(metrics({ pauses: withPauses({ clusters }) })).fixes[0];
    expect(fix.key).toBe('hesitation');
    expect(fix.evidence).toEqual([
      { startWordId: 2, endWordId: 5 },
      { startWordId: 9, endWordId: 11 },
      { startWordId: 13, endWordId: 15 },
    ]);
    // A cluster starting at the first word has no word before it.
    const first = { startMs: W[0].startMs, endMs: W[1].endMs, events: 2 };
    expect(compose(metrics({ pauses: withPauses({ clusters: [first] }) })).fixes[0].evidence).toEqual([{ startWordId: 0, endWordId: 1 }]);
  });

  it('fillers quote each filler with two words either side, skipping ones the hesitation fix already quotes', () => {
    const fillers = flagFillers(0, 4, 12, 27);
    expect(compose(metrics({ fillers })).fixes[0].evidence).toEqual([
      { startWordId: 0, endWordId: 2 },
      { startWordId: 2, endWordId: 6 },
      { startWordId: 10, endWordId: 14 },
    ]);
    const hesitant = compose(metrics({ fillers, pauses: withPauses({ clusters: [cluster(3, 5)] }) }));
    expect(hesitant.fixes[1].evidence).toEqual([
      { startWordId: 0, endWordId: 2 },
      { startWordId: 10, endWordId: 14 },
      { startWordId: 25, endWordId: 27 },
    ]);
    // Back-to-back fillers ("um um") share one quote instead of two near-identical ones.
    expect(compose(metrics({ fillers: flagFillers(4, 5, 6, 12) })).fixes[0].evidence).toEqual([
      { startWordId: 2, endWordId: 6 },
      { startWordId: 10, endWordId: 14 },
    ]);
    // ...but a filler outside the last quote gets its own, even in a chain.
    expect(compose(metrics({ fillers: flagFillers(4, 6, 8) })).fixes[0].evidence).toEqual([
      { startWordId: 2, endWordId: 6 },
      { startWordId: 6, endWordId: 10 },
    ]);
    // When every filler sits in a hesitation, they are still quoted rather than the fix dropped.
    expect(keys(metrics({ fillers: flagFillers(4), pauses: withPauses({ clusters: [cluster(3, 5)] }) }))).toEqual(['hesitation', 'fillers']);
  });

  it('pace quotes the fastest (or slowest) 15 s that has words in it', () => {
    const spread = say(TEXT, 1000); // ids 0–14 start in 0–15 s, ids 15–27 after
    const pace = (wpm: number, series: number[]) => metrics({ pace: { ...metrics().pace, wpm, band: 'flag', series } });
    expect(compose(pace(200, [130, 230]), spread).fixes[0]).toMatchObject({ key: 'pace_fast', evidence: [{ startWordId: 15, endWordId: 27 }] });
    expect(compose(pace(80, [100, 60]), spread).fixes[0]).toMatchObject({ key: 'pace_slow', evidence: [{ startWordId: 15, endWordId: 27 }] });
    // A silent last 15 s (0 wpm) has nothing to quote: the slowest one with words is.
    expect(compose(pace(80, [70, 90, 0]), spread).fixes[0].evidence).toEqual([{ startWordId: 0, endWordId: 14 }]);
  });

  it('a quote is at most 20 words', () => {
    const fast = metrics({ pace: { ...metrics().pace, wpm: 200, band: 'flag', series: [200] } });
    expect(compose(fast).fixes[0].evidence).toEqual([{ startWordId: 0, endWordId: 19 }]);
  });

  it('monotone quotes the words in each flat stretch, even when the pitch overall is varied', () => {
    const pitch = { sdSt: 2.5, band: 'varied' as const, flatStretches: [{ startMs: W[20].startMs, endMs: W[24].endMs }] };
    expect(compose(metrics({ pitch })).fixes).toMatchObject([{ key: 'monotone', evidence: [{ startWordId: 20, endWordId: 24 }] }]);
    // Flat overall but no stretch to point at: nothing to quote, so no fix.
    expect(keys(metrics({ pitch: { sdSt: 1.5, band: 'flat', flatStretches: [] } }))).toEqual([]);
  });

  it('too short: the one fix is to speak longer, with no strength', () => {
    const report = composeLocalReport({ durationMs: 14_999, words: [], metrics: null });
    expect(report).toMatchObject({ strength: null, fixes: [{ key: 'too_short', evidence: [] }], nextFocus: { key: 'too_short' } });
  });
});

/** Camera data: facing 40% (flag), centred, unless overridden. */
const face = (over: Partial<NonNullable<ReportMetrics['face']>> = {}): ReportMetrics['face'] => ({
  delegate: 'GPU',
  calibrated: true,
  fps: 15,
  faceLost: [],
  smiles: [],
  headTilts: [],
  headMovement: { sdDeg: 3, band: 'natural' },
  expressiveness: { sd: 0.1, band: 'natural' },
  framing: 'centred',
  eyeContactPct: 40,
  eyeContactBand: 'flag',
  lookAways: [],
  longestLookAwayMs: 0,
  ...over,
});
const away = (from: number, to: number, duringPause = false) => ({ startMs: W[from].startMs, endMs: W[to].endMs, duringPause });

describe('composeLocalReport: camera rungs', () => {
  it('eye contact in the flag band quotes the longest mid-sentence look-aways first; ones in a pause are normal and left out', () => {
    const lookAways = [away(1, 2, true), away(10, 11), away(20, 24)];
    expect(compose(metrics({ face: face({ lookAways }) })).fixes).toMatchObject([
      { key: 'eye_contact', evidence: [{ startWordId: 20, endWordId: 24 }, { startWordId: 10, endWordId: 11 }] },
    ]);
    // Every look-away was in a pause: those are what there is to quote.
    expect(compose(metrics({ face: face({ lookAways: [away(1, 2, true)] }) })).fixes[0].evidence).toEqual([{ startWordId: 1, endWordId: 2 }]);
  });

  it('eye contact in the ok band, or no camera data, gives no eye-contact fix', () => {
    expect(keys(metrics({ face: face({ eyeContactPct: 55, eyeContactBand: 'ok', lookAways: [away(10, 11)] }) }))).toEqual([]);
    expect(keys(metrics({ face: null }))).toEqual([]);
  });

  it('framing off centre is a fix about the whole speech (no quote); centred or uncalibrated is none', () => {
    const ok = { eyeContactPct: 80, eyeContactBand: 'good' as const };
    expect(compose(metrics({ face: face({ ...ok, framing: 'low' }) })).fixes).toMatchObject([{ key: 'framing', title: 'Framing', evidence: [] }]);
    expect(keys(metrics({ face: face({ ...ok, framing: null }) }))).toEqual([]);
  });

  it('come after the voice rungs, in ladder order: monotone → eye_contact → framing', () => {
    const pitch = { sdSt: 1.5, band: 'flat' as const, flatStretches: [{ startMs: W[20].startMs, endMs: W[24].endMs }] };
    expect(keys(metrics({ pitch, face: face({ framing: 'too-close', lookAways: [away(10, 11)] }) }))).toEqual(['monotone', 'eye_contact', 'framing']);
  });
});

describe('composeLocalReport: no words heard', () => {
  it('a long recording with no transcribed words is a too-short-style report: check the mic, no quote-less fixes', () => {
    const silent = metrics({ pace: { wpm: 0, band: 'flag', speakingMs: 0, series: [0, 0, 0, 0], slowStart: false, firstWordMs: null } });
    const report = compose(silent, []);
    expect(report).toMatchObject({ strength: null, fixes: [{ key: 'too_short', title: 'No speech heard', evidence: [] }], nextFocus: { key: 'too_short' } });
    expect(report.fixes).toHaveLength(1);
    expect(report.fixes[0].detail).toMatch(/microphone/);
  });
});

describe('composeLocalReport: strength', () => {
  const beat = (afterWordId: number) => ({ afterWordId, startMs: W[afterWordId].endMs, endMs: W[afterWordId].endMs + 1200, kind: 'beat' as const });

  it('is the first good metric in ladder order, quoting where it shows', () => {
    // All good: the quick start wins, quoting the first sentence.
    expect(compose(metrics({ pauses: withPauses({ pauses: [beat(19)] }) })).strength).toMatchObject({
      key: 'quick_start',
      evidence: [{ startWordId: 0, endWordId: 8 }],
    });
    // Then deliberate beats (none of them hesitations), quoting the sentence the beat followed.
    expect(compose(metrics({ pace: slow, pauses: withPauses({ pauses: [beat(19)] }) })).strength).toMatchObject({
      key: 'beats',
      evidence: [{ startWordId: 9, endWordId: 19 }],
    });
    // Then few fillers, quoting the longest sentence without one (not the longer one that has it).
    expect(compose(metrics({ pace: slow, fillers: { ...metrics().fillers, count: 1, perMin: 1, hits: [{ wordId: 12, kind: 'filler' }] } })).strength).toMatchObject({
      key: 'few_fillers',
      evidence: [{ startWordId: 0, endWordId: 8 }],
    });
    // Then a good pace.
    const okFillers = { ...metrics().fillers, perMin: 3, band: 'ok' as const };
    expect(compose(metrics({ pace: slow, fillers: okFillers })).strength?.key).toBe('steady_pace');
  });

  it('beats do not count while there is a hesitation, and an ok band is not a strength', () => {
    const hesitant = withPauses({ pauses: [beat(19)], clusters: [cluster(3, 5)] });
    const okEverything = metrics({ pace: { ...slow, wpm: 100, band: 'ok' }, fillers: { ...metrics().fillers, perMin: 3, band: 'ok' }, pauses: hesitant });
    expect(compose(okEverything).strength).toBeNull();
  });
});
