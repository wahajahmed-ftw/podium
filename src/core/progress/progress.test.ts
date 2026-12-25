import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareAttempts, streak, trends, workOnNext, type ProgressRow } from './progress';

const row = (over: Partial<ProgressRow> = {}): ProgressRow => ({
  createdAt: 0,
  status: 'local_ready',
  wpm: 140,
  fillersPerMin: 3,
  pitchSdSt: 2.5,
  eyeContactPct: null,
  nextFocus: 'fillers',
  scores: null,
  ...over,
});

/** Runs with the process in `tz`, so "a day" is that zone's calendar day. */
function inZone(tz: string) {
  let before: string | undefined;
  beforeAll(() => {
    before = process.env.TZ;
    process.env.TZ = tz;
  });
  afterAll(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
}

describe('streak: consecutive local calendar days with a finished report, ending today or yesterday', () => {
  inZone('Europe/London');
  const at = (day: number, hour = 10, minute = 0) => new Date(2026, 10, day, hour, minute).getTime(); // November 2026
  const done = (...times: number[]) => times.map((createdAt) => row({ createdAt }));

  it('counts back from today, one per day however many sessions that day', () => {
    expect(streak(done(at(17, 9), at(17, 8), at(16), at(15)), at(17, 20))).toBe(3);
  });
  it('still counts when today has none yet (it ends yesterday), and is 0 once a whole day was missed', () => {
    expect(streak(done(at(16), at(15)), at(17, 23, 59))).toBe(2);
    expect(streak(done(at(15), at(14)), at(17, 0, 1))).toBe(0);
  });
  it('stops at the first gap', () => {
    expect(streak(done(at(17), at(16), at(14), at(13)), at(17, 12))).toBe(2);
  });
  it('midnight is the boundary: 23:59 and 00:01 are two days', () => {
    expect(streak(done(at(17, 0, 1), at(16, 23, 59)), at(17, 0, 2))).toBe(2);
  });
  it('a too-short, abandoned, failed or unanalysed session does not keep it going', () => {
    for (const status of ['too_short', 'abandoned', 'failed', 'recorded']) {
      expect(streak([row({ createdAt: at(17), status }), ...done(at(16))], at(17, 12))).toBe(1);
      expect(streak([row({ createdAt: at(16), status }), ...done(at(15))], at(17, 12))).toBe(0);
    }
  });
  it('nor does a recording where no speech was heard (a finished report whose next focus is too_short)', () => {
    const noSpeech = (createdAt: number) => row({ createdAt, wpm: null, fillersPerMin: null, pitchSdSt: null, nextFocus: 'too_short' });
    expect(streak([noSpeech(at(17)), ...done(at(16))], at(17, 12))).toBe(1);
    expect(streak([noSpeech(at(16)), ...done(at(15))], at(17, 12))).toBe(0);
  });
  it('steps over a daylight-saving change by calendar day, not 24 hours (London springs forward on 29 Mar)', () => {
    const march = (day: number, hour: number, minute: number) => new Date(2026, 2, day, hour, minute).getTime();
    expect(streak(done(march(30, 0, 30), march(29, 0, 30), march(28, 0, 30)), march(30, 0, 40))).toBe(3);
  });
});

describe('streak: the days are the Mac’s local days, not UTC', () => {
  inZone('Asia/Tokyo'); // UTC+9: 08:00 on 17 Nov here is still 16 Nov in UTC
  it('a session at 20:00 yesterday and one at 08:00 today make 2 days', () => {
    const rows = [row({ createdAt: new Date(2026, 10, 17, 8).getTime() }), row({ createdAt: new Date(2026, 10, 16, 20).getTime() })];
    expect(streak(rows, new Date(2026, 10, 17, 9).getTime())).toBe(2);
  });
});

describe('trends: the last 14 sessions with metrics, oldest first', () => {
  it('takes only the newest 14 sessions with metrics, in time order', () => {
    const rows = Array.from({ length: 20 }, (_, i) => row({ wpm: 200 - i })); // newest first: 200, 199, …
    expect(trends(rows)).toMatchObject({ sessions: 14, wpm: [187, 188, 189, 190, 191, 192, 193, 194, 195, 196, 197, 198, 199, 200] });
  });
  it('too-short, abandoned and failed sessions, and reports without a pace, neither show nor use up the window', () => {
    const skipped = [
      row({ status: 'too_short' }),
      row({ status: 'abandoned', wpm: null }),
      row({ status: 'failed' }),
      row({ wpm: null }),
      row({ nextFocus: 'too_short' }), // no speech heard, even if a pace were ever stored for it
    ];
    const rows = [...skipped, ...Array.from({ length: 14 }, (_, i) => row({ fillersPerMin: 14 - i }))];
    expect(trends(rows)).toMatchObject({ sessions: 14, fillersPerMin: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] });
  });
  it('eye contact comes only from camera sessions in the window; a missing pitch is left out, not a zero', () => {
    const rows = [row({ eyeContactPct: 71 }), row({ pitchSdSt: null }), row({ eyeContactPct: 52, pitchSdSt: 1.8 })];
    expect(trends(rows)).toMatchObject({ sessions: 3, wpm: [140, 140, 140], fillersPerMin: [3, 3, 3], pitchSdSt: [1.8, 2.5], eyeContactPct: [52, 71] });
  });
  it('score trends: oldest first over the same window; overall and Claude’s scores only from coached speeches, never a gap filled with 0', () => {
    const scored = (overall: number | undefined, delivery: number) => ({ scoringVersion: 1, delivery, voice: 6, ...(overall !== undefined && { overall, vocabulary: 5, content: 6, focus: 7, structure: 4 }) });
    const rows = [
      row({ scores: scored(7.4, 8) }),
      row({ scores: scored(undefined, 7) }), // coaching failed: calculated scores only
      row({ status: 'too_short', scores: scored(9.9, 10) }), // never counts
      row({ scores: null, wpm: null }), // nothing measured
      row({ scores: scored(6.1, 6) }),
      ...Array.from({ length: 13 }, () => row({ scores: scored(1, 1) })), // older than the 14 in the window: only 11 of them fit
    ];
    const { sessions, scores } = trends(rows);
    expect(sessions).toBe(14);
    expect(scores.overall).toEqual([...Array(11).fill(1), 6.1, 7.4]);
    expect(scores.delivery).toEqual([...Array(11).fill(1), 6, 7, 8]);
    expect(scores.focus).toHaveLength(13);
  });
  it('a camera session older than the window does not count', () => {
    const rows = [...Array.from({ length: 14 }, () => row()), row({ eyeContactPct: 90 })];
    expect(trends(rows).eyeContactPct).toEqual([]);
  });
});

describe('workOnNext: the most common next focus in the last 10 sessions that have one', () => {
  const keys = (...ks: (ProgressRow['nextFocus'])[]) => ks.map((nextFocus) => row({ nextFocus }));

  it('picks the most common, and says how many of how many', () => {
    expect(workOnNext(keys('fillers', 'hesitation', 'hesitation', 'monotone', 'hesitation'))).toEqual({ key: 'hesitation', count: 3, of: 5 });
  });
  it('a tie goes to the one seen most recently', () => {
    expect(workOnNext(keys('monotone', 'fillers', 'hesitation', 'fillers', 'monotone'))).toMatchObject({ key: 'monotone', count: 2 });
    expect(workOnNext(keys('fillers', 'monotone', 'monotone', 'fillers'))).toMatchObject({ key: 'fillers', count: 2 });
  });
  it('looks at 10 sessions only; ones without a next focus are skipped and do not use up the window', () => {
    const rows = [...keys(null, null), ...keys('fillers', 'fillers', 'fillers', 'fillers'), ...keys(...Array<'monotone'>(6).fill('monotone')), ...keys('fillers', 'fillers', 'fillers')];
    expect(workOnNext(rows)).toEqual({ key: 'monotone', count: 6, of: 10 });
  });
  it('too-short and no-speech sessions are not a focus to work on, and do not use up the window', () => {
    const rows = [...keys('too_short', 'too_short', 'too_short'), ...keys('fillers'), ...keys(...Array<'monotone'>(9).fill('monotone')), ...keys('fillers', 'fillers', 'fillers')];
    expect(workOnNext(rows)).toEqual({ key: 'monotone', count: 9, of: 10 });
  });
  it('is null with nothing to go on', () => {
    expect(workOnNext([])).toBeNull();
    expect(workOnNext(keys(null))).toBeNull();
    expect(workOnNext(keys('too_short'))).toBeNull();
  });
});

describe('compareAttempts: the retry line', () => {
  const before = { wpm: 120, fillersPerMin: 5, pitchSdSt: null, eyeContactPct: 52 };
  const after = { wpm: 142, fillersPerMin: 3.1, pitchSdSt: 2.6, eyeContactPct: null };
  it('both attempts scored overall: the overall alone', () => {
    expect(compareAttempts({ ...before, overall: 6.1 }, { ...after, overall: 6.7 })).toEqual([{ metric: 'overall', before: 6.1, after: 6.7 }]);
  });
  it('either without an overall: each metric both have, one missing on either side left out', () => {
    const measures = [
      { metric: 'fillersPerMin', before: 5, after: 3.1 },
      { metric: 'wpm', before: 120, after: 142 },
    ];
    expect(compareAttempts(before, after)).toEqual(measures);
    expect(compareAttempts({ ...before, overall: 6.1 }, after)).toEqual(measures);
  });
});
