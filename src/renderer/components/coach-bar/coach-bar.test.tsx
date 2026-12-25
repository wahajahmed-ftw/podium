import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CoachBar, coachProgress } from './coach-bar';

describe('coachProgress: fast to 70 % by a quarter of the usual time, then a crawl that never passes 95 %', () => {
  const n = 20_000;
  it('starts at 0 and reaches 70 % at 0.25·N', () => {
    expect(coachProgress(0, n)).toBe(0);
    expect(coachProgress(0.25 * n, n)).toBeCloseTo(70, 9);
    expect(coachProgress(0.125 * n, n)).toBeGreaterThan(55); // front-loaded: well past half way at half that time
  });
  it('is monotonic and never over 95 %, however long Claude takes', () => {
    const samples = Array.from({ length: 2001 }, (_, i) => coachProgress(i * 100, n)); // 0 to 200 s, ten times N
    samples.slice(1).forEach((p, i) => expect(p).toBeGreaterThanOrEqual(samples[i]));
    expect(Math.max(...samples)).toBeLessThan(95);
    expect(coachProgress(1e9, n)).toBeLessThanOrEqual(95);
  });
  it('scales with N: the same share of N gives the same progress', () => {
    expect(coachProgress(0.6 * 8_000, 8_000)).toBeCloseTo(coachProgress(0.6 * 40_000, 40_000), 9);
  });
});

describe('CoachBar', () => {
  it('says the usual time in whole seconds and shows no percentage', () => {
    const html = renderToStaticMarkup(<CoachBar typicalMs={14_210} title="Claude is reviewing your speech…" />);
    expect(html).toContain('Usually about 14 s');
    expect(html).toContain('Claude is reviewing your speech…');
    expect(html.replace(/<[^>]+>/g, '')).not.toContain('%');
  });
  it('done fills the bar', () => {
    expect(renderToStaticMarkup(<CoachBar typicalMs={20_000} done />)).toContain('aria-valuenow="100"');
  });
});
