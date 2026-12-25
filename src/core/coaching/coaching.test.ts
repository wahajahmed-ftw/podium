import { describe, expect, it } from 'vitest';
import { coachPayload, contextFillerCandidates, Feedback, validateFeedback } from './coaching';

const toWords = (text: string) => text.split(' ').map((t, i) => ({ id: i, text: t, startMs: i * 400, endMs: i * 400 + 300 }));
const phrases = (text: string) => contextFillerCandidates(toWords(text)).map((c) => `${c.id}:${c.phrase}`);

describe('contextFillerCandidates', () => {
  it('flags "you know" unless a question word follows', () => {
    expect(phrases('it was, you know, fine')).toEqual(['2:you know']);
    expect(phrases('you know what I did')).toEqual([]);
    expect(phrases('you know how it goes, you know why')).toEqual([]);
  });
  it('flags "so" only where it opens a sentence, and "right" only as a question', () => {
    expect(phrases('So it works. so we ship it so that it lands')).toEqual(['0:so', '3:so']);
    expect(phrases('That is right. Right? turn right')).toEqual(['3:right?']);
  });
  it('flags the one-word and two-word candidates through punctuation and case', () => {
    expect(phrases('Like, I mean it is kind of basically literally sort of actually fine')).toEqual([
      '0:like', '1:i mean', '5:kind of', '7:basically', '8:literally', '9:sort of', '11:actually',
    ]);
  });
});

describe('coachPayload', () => {
  it('lists each word as id|start in seconds|text', () => {
    const words = [{ id: 4, text: 'So', startMs: 1250, endMs: 1400 }, { id: 5, text: '[um]', startMs: 61_000, endMs: 61_300 }];
    const metrics = {
      durationMs: 62_000,
      fillers: { count: 1, perMin: 0.97, band: 'good' as const, hits: [{ wordId: 5, kind: 'filler' as const }] },
      pace: { wpm: 1, band: 'flag' as const, speakingMs: 1, series: [1], slowStart: false, firstWordMs: 1250 },
      pauses: null,
      pitch: null,
    };
    const payload = JSON.parse(coachPayload({ mode: 'off-the-cuff', topic: 'T', speechSecs: 60, words, metrics, localReport: { strength: null, fixes: [], nextFocus: null } }));
    expect(payload.words).toBe('4|1.25|So\n5|61.00|[um]');
    expect(payload).toMatchObject({ fillerIds: [5], contextFillerCandidateIds: [4], timing: { allowedSecs: 60, spokeSecs: 62, firstWordSecs: 1.3 } });
  });

  it('camera off: no face keys at all (the payload, and so its cache key, is what voice-only always sent); camera on: a text summary only', () => {
    const words = [{ id: 0, text: 'So', startMs: 1000, endMs: 1300 }];
    const metrics = {
      durationMs: 60_000,
      fillers: { count: 0, perMin: 0, band: 'good' as const, hits: [] },
      pace: { wpm: 140, band: 'good' as const, speakingMs: 1, series: [140], slowStart: false, firstWordMs: 1000 },
      pauses: null,
      pitch: null,
    };
    const send = (m: typeof metrics & { face?: unknown }) =>
      coachPayload({ mode: 'off-the-cuff', topic: 'T', speechSecs: 60, words, metrics: m as never, localReport: { strength: null, fixes: [], nextFocus: null } });
    expect(send({ ...metrics, face: null })).toBe(send(metrics));
    expect(send(metrics)).not.toMatch(/eye|look|face|framing|smile/i);

    const face = {
      delegate: 'GPU', calibrated: true, fps: 15, faceLost: [{ startMs: 0, endMs: 1000 }], smiles: [{ startMs: 1, endMs: 600 }], headTilts: [],
      headMovement: { sdDeg: 3.2, band: 'natural' }, expressiveness: { sd: 0.02, band: 'low' }, framing: 'low',
      eyeContactPct: 64, eyeContactBand: 'ok', longestLookAwayMs: 2500,
      lookAways: [{ startMs: 12_040, endMs: 14_540, duringPause: true }, { startMs: 44_000, endMs: 45_200, duringPause: false }],
    };
    expect(JSON.parse(send({ ...metrics, face })).metrics).toMatchObject({
      eyeContactPct: 64, eyeContactBand: 'ok', lookAways: 2, lookAwaysDuringPauses: 1, lookAwayTimes: [[12, 14.5], [44, 45.2]],
      headMovement: 'natural', expressiveness: 'low', framing: 'low', smiles: 1,
    });
  });
});

// "So dashboards [um] hide the question you forgot to ask. That is my point." plus 45 filler words.
const WORDS = toWords(`So dashboards [um] hide the question you forgot to ask. That is my point. ${Array(45).fill('word').join(' ')}`);
const range = (startWordId: number, endWordId: number) => ({ startWordId, endWordId });
const FEEDBACK: Feedback = {
  summary: 's',
  strength: { title: 'A clear claim', detail: 'd', evidence: [range(0, 9)] },
  fixes: [
    { key: 'weak_close', title: 'Close', detail: 'd', evidence: [range(10, 13)], tryThis: 't' },
    { key: 'fillers', title: 'Um', detail: 'd', evidence: [range(2, 2), range(0, 1)], tryThis: 't' },
  ],
  contextFillerIds: [0],
  vocabulary: [{ range: range(3, 5), original: 'hide the question', better: ['bury the question'], why: 'w' }],
  rewrite: { range: range(10, 13), original: 'That is my point.', rewritten: 'Start from the decision.' },
  structure: { opening: 'strong', body: 'ok', close: 'weak', note: 'n' },
  checkThis: null,
  nextFocus: { key: 'weak_close', drill: 'Land it.' },
  ratings: { vocabulary: { score: 3, why: 'w' }, content: { score: 7, why: 'w' }, focus: { score: 8, why: 'w' }, structure: { score: 6, why: 'w' } },
};
const validate = (patch: Partial<Feedback>) => validateFeedback({ ...FEEDBACK, ...patch }, WORDS);

describe('validateFeedback', () => {
  it('keeps every item whose word ids and quotes are real, matching quotes regardless of case and punctuation', () => {
    const { feedback, dropped } = validate({
      vocabulary: [{ range: range(0, 2), original: 'so, Dashboards um', better: [], why: 'w' }],
      rewrite: { range: range(10, 13), original: 'that is my point', rewritten: 'r' },
    });
    expect(dropped).toEqual([]);
    expect(feedback).toMatchObject({ strength: FEEDBACK.strength, fixes: FEEDBACK.fixes, contextFillerIds: [0], vocabulary: [{ original: 'so, Dashboards um' }], rewrite: { original: 'that is my point' } });
  });
  it('drops a point whose evidence names unknown ids, runs backwards or spans over 40 words', () => {
    const { feedback, dropped } = validate({
      strength: { ...FEEDBACK.strength, evidence: [range(9, 0)] },
      fixes: [
        { ...FEEDBACK.fixes[0], evidence: [range(10, 13), range(58, 999)] },
        { ...FEEDBACK.fixes[1], evidence: [range(0, 40)] }, // 41 words
        { ...FEEDBACK.fixes[1], title: 'kept', evidence: [range(1, 40)] }, // exactly 40
      ],
    });
    expect(feedback.strength).toBeNull();
    expect(feedback.fixes.map((f) => f.title)).toEqual(['kept']);
    expect(dropped).toEqual([
      'strength: range 9–0 runs backwards',
      'fix 1: word ids 58–999 are not in the transcript',
      'fix 2: range 0–40 is over 40 words',
    ]);
  });
  it('drops a vocabulary item or rewrite whose original is not what those words say', () => {
    const { feedback, dropped } = validate({
      vocabulary: [FEEDBACK.vocabulary[0], { range: range(3, 5), original: 'hide the answer', better: [], why: 'w' }],
      rewrite: { range: range(10, 12), original: 'That is my point.', rewritten: 'r' },
    });
    expect(feedback.vocabulary).toEqual([FEEDBACK.vocabulary[0]]);
    expect(feedback.rewrite).toBeNull();
    expect(dropped).toEqual(['vocabulary 2: "hide the answer" is not what words 3–5 say', 'rewrite: "That is my point." is not what words 10–12 say']);
  });
  it('keeps only confirmed fillers that were candidates, once each', () => {
    const { feedback, dropped } = validate({ contextFillerIds: [0, 0, 1, 2] });
    expect(feedback.contextFillerIds).toEqual([0]);
    expect(dropped).toEqual(['context filler 1: not a candidate', 'context filler 2: not a candidate']);
  });
});

// The zod schema is main's re-check of Claude's answer: a rating outside 1–10, a fraction or a missing one fails the whole answer.
describe('Feedback (coach-v2): ratings out of 10', () => {
  const rated = (patch: Partial<Feedback['ratings']>) => Feedback.safeParse({ ...FEEDBACK, ratings: { ...FEEDBACK.ratings, ...patch } }).success;
  it('accepts whole scores from 1 to 10', () => {
    expect(rated({ vocabulary: { score: 1, why: 'w' }, focus: { score: 10, why: 'w' } })).toBe(true);
  });
  it.each([0, 11, -3, 6.5])('rejects a score of %d', (score) => {
    expect(rated({ content: { score, why: 'w' } })).toBe(false);
  });
  it('rejects a missing rating, a missing why, a why over 160 characters, and the old 1–5 scores', () => {
    expect(Feedback.safeParse({ ...FEEDBACK, ratings: { ...FEEDBACK.ratings, focus: undefined } }).success).toBe(false);
    expect(rated({ structure: { score: 6 } as never })).toBe(false);
    expect(rated({ structure: { score: 6, why: 'x'.repeat(161) } })).toBe(false);
    expect(Feedback.safeParse({ ...FEEDBACK, ratings: undefined, scores: { clarity: 4, structure: 3, delivery: 3, language: 3 } }).success).toBe(false);
  });
});
