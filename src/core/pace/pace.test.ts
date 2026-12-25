import { describe, expect, it } from 'vitest';
import { paceBand, paceMetrics } from './pace';

/** `texts` spoken one after another from `startMs`, each word `stepMs` apart and 200 ms long. */
const speech = (texts: string[], startMs = 0, stepMs = 500) => texts.map((text, id) => ({ id, text, startMs: startMs + id * stepMs, endMs: startMs + id * stepMs + 200 }));

describe('paceBand (good 120–165, ok 90–120 or 165–180, flag < 90 or > 180)', () => {
  it.each([
    [89.99, 'flag'],
    [90, 'ok'],
    [119.99, 'ok'],
    [120, 'good'],
    [165, 'good'],
    [165.01, 'ok'],
    [180, 'ok'],
    [180.01, 'flag'],
  ])('%s wpm is %s', (wpm, band) => expect(paceBand(wpm)).toBe(band));
});

describe('paceMetrics', () => {
  it('WPM counts non-filler words over speaking time (first word start to last word end), not over the recording', () => {
    // 11 real words + 2 fillers + 1 repeated word, from 1000 ms to 1000 + 13 * 500 + 200 = 7700 ms → 6.7 s of speaking
    const words = speech(['So', '[um]', 'the', 'the', 'team', 'uh', 'looks', 'at', 'a', 'chart', 'and', 'it', 'answers', 'nothing.'], 1000);
    const m = paceMetrics(words, 60_000);
    expect(m.speakingMs).toBe(6700);
    expect(m.wpm).toBeCloseTo((11 / 6700) * 60_000, 6);
  });

  it('flags a slow start only after 3000 ms', () => {
    expect(paceMetrics(speech(['Hi', 'there'], 3000), 20_000)).toMatchObject({ slowStart: false, firstWordMs: 3000 });
    expect(paceMetrics(speech(['Hi', 'there'], 3001), 20_000)).toMatchObject({ slowStart: true, firstWordMs: 3001 });
  });

  it('the sparkline has one WPM per 15 s; a word starting at exactly 15 000 ms is in the second bucket', () => {
    const words = [
      { id: 0, text: 'one', startMs: 14_999, endMs: 15_100 },
      { id: 1, text: 'two', startMs: 15_000, endMs: 15_300 },
      { id: 2, text: 'three', startMs: 15_400, endMs: 15_600 },
      { id: 3, text: '[um]', startMs: 15_700, endMs: 15_900 },
    ];
    expect(paceMetrics(words, 30_000).series).toEqual([4, 8]); // 1 and 2 non-filler words per 15 s
  });

  it('a leftover under 15 s is folded into the last bucket instead of making a noisy short one', () => {
    const words = [
      { id: 0, text: 'a', startMs: 1000, endMs: 1200 },
      { id: 1, text: 'b', startMs: 50_000, endMs: 50_200 },
      { id: 2, text: 'c', startMs: 69_000, endMs: 69_200 },
    ];
    // 70 s → buckets 0–15, 15–30, 30–45, 45–70 (25 s): 1, 0, 0, 2 words
    expect(paceMetrics(words, 70_000).series).toEqual([4, 0, 0, 4.8]);
  });

  it('no words is 0 WPM, not a division by zero', () => {
    expect(paceMetrics([], 20_000)).toMatchObject({ wpm: 0, speakingMs: 0, series: [0], firstWordMs: null });
  });
});
