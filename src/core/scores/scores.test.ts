import { describe, expect, it } from 'vitest';
import type { ReportMetrics } from '../local-report/local-report';
import { ANCHORS, calculatedScores, fromAnchors, overallScore, scoresFor, SCORING_VERSION } from './scores';

describe('fromAnchors: the anchors, at every boundary and past the ends', () => {
  it.each([
    ['pace', 60, 3], ['pace', 90, 3], ['pace', 107.5, 6.5], ['pace', 125, 10], ['pace', 140, 10], ['pace', 155, 10], ['pace', 190, 3], ['pace', 230, 3],
    ['fillersPerMin', 0, 10], ['fillersPerMin', 2, 8], ['fillersPerMin', 3, 6.5], ['fillersPerMin', 4, 5], ['fillersPerMin', 8, 1], ['fillersPerMin', 20, 1],
    ['hesitationsPerMin', 0, 10], ['hesitationsPerMin', 3, 5], ['hesitationsPerMin', 6, 1], ['hesitationsPerMin', 9, 1],
    ['pitchSdSt', 0.5, 2], ['pitchSdSt', 1.2, 2], ['pitchSdSt', 2, 5], ['pitchSdSt', 3.5, 10], ['pitchSdSt', 6, 10],
    ['eyeContactPct', 0, 1], ['eyeContactPct', 50, 4], ['eyeContactPct', 70, 7], ['eyeContactPct', 90, 10], ['eyeContactPct', 100, 10],
  ] as const)('%s %d → %d', (table, x, score) => {
    expect(fromAnchors(x, ANCHORS[table])).toBeCloseTo(score, 9);
  });
});

const metrics = (over: Partial<ReportMetrics> = {}): ReportMetrics => ({
  durationMs: 60_000,
  fillers: { count: 0, perMin: 0, band: 'good', hits: [] },
  pace: { wpm: 140, band: 'good', speakingMs: 55_000, series: [140], slowStart: false, firstWordMs: 500 },
  pauses: { noiseFloor: 0, quietBelow: 0.02, pauses: [], longCount: 0, clusters: [] },
  pitch: { sdSt: 3.5, band: 'varied', flatStretches: [] },
  face: null,
  ...over,
});
const pause = (kind: 'hesitation' | 'long-hesitation' | 'beat') => ({ afterWordId: 0, startMs: 0, endMs: 1500, kind });

describe('calculatedScores', () => {
  it('delivery is the mean of pace, fillers and hesitations per minute, rounded', () => {
    // pace 10, fillers 3/min → 6.5, two hesitations in 30 s = 4/min → 3.67: mean 6.72 → 7
    const m = metrics({ durationMs: 30_000, fillers: { count: 2, perMin: 3, band: 'ok', hits: [] }, pauses: { ...metrics().pauses!, pauses: [pause('hesitation'), pause('long-hesitation'), pause('beat')] } });
    expect(calculatedScores(m).delivery).toBe(7);
  });
  it('without pauses (the signal failed) delivery is pace and fillers only, and voice is left out with no pitch', () => {
    const m = metrics({ pace: { ...metrics().pace, wpm: 90 }, pauses: null, pitch: null });
    expect(calculatedScores(m)).toEqual({ delivery: 7 }); // (3 + 10) / 2 = 6.5 → 7
  });
  it('voice from pitch variation, eye contact only with the camera on', () => {
    expect(calculatedScores(metrics())).toEqual({ delivery: 10, voice: 10 });
    const face = { eyeContactPct: 71 } as NonNullable<ReportMetrics['face']>;
    expect(calculatedScores(metrics({ pitch: { sdSt: 2.6, band: 'varied', flatStretches: [] }, face }))).toEqual({ delivery: 10, voice: 7, eyeContact: 7 });
  });
});

describe('overallScore: Delivery 25 · Content 20 · Vocabulary 15 · Focus 15 · Structure 15 · Voice 10', () => {
  const claude = { vocabulary: 3, content: 7, focus: 8, structure: 6 };
  it('camera off: the weighted mean, one decimal', () => {
    // (8·25 + 7·20 + 3·15 + 8·15 + 6·15 + 7·10) / 100 = 6.65
    expect(overallScore({ delivery: 8, voice: 7, ...claude })).toBe(6.7);
    expect(overallScore({ delivery: 10, voice: 10, vocabulary: 10, content: 10, focus: 10, structure: 10 })).toBe(10);
  });
  it('camera on: eye contact takes 10 % and the rest scale down to fit', () => {
    expect(overallScore({ delivery: 8, voice: 7, eyeContact: 7, ...claude })).toBe(6.7); // 0.9 · 6.65 + 0.1 · 7 = 6.685
    expect(overallScore({ delivery: 8, voice: 7, eyeContact: 1, ...claude })).toBe(6.1); // 5.985 + 0.1
  });
  it('no pitch: voice drops out and the other weights fill its place', () => {
    // (8·25 + 7·20 + 3·15 + 8·15 + 6·15) / 90 = 6.61
    expect(overallScore({ delivery: 8, ...claude })).toBe(6.6);
  });
  it('needs Claude: no overall while any Claude score is missing', () => {
    expect(overallScore({ delivery: 8, voice: 7 })).toBeUndefined();
    expect(overallScore({ delivery: 8, voice: 7, ...claude, focus: undefined })).toBeUndefined();
  });
});

describe('scoresFor', () => {
  it('stamps the scoring version, adds Claude’s ratings and the overall; without ratings, no overall', () => {
    const r = (score: number) => ({ score, why: 'w' });
    expect(scoresFor(metrics(), { vocabulary: r(10), content: r(10), focus: r(10), structure: r(10) })).toEqual({
      scoringVersion: SCORING_VERSION, delivery: 10, voice: 10, vocabulary: 10, content: 10, focus: 10, structure: 10, overall: 10,
    });
    expect(scoresFor(metrics(), null)).toEqual({ scoringVersion: SCORING_VERSION, delivery: 10, voice: 10 });
  });
});
