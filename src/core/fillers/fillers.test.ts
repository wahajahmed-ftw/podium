import { describe, expect, it } from 'vitest';
import { fillerBand, fillerMetrics, findFillers, isFillerToken } from './fillers';

const words = (...texts: string[]) => texts.map((text, id) => ({ id, text }));

describe('isFillerToken (after stripping punctuation)', () => {
  it.each([
    ['um', true],
    ['[um]', true],
    ['Umm,', true],
    ['uh', true],
    ['[uh]', true],
    ['uhh...', true],
    ['er', true],
    ['erm', true],
    ['errm', true],
    ['ah', true],
    ['Ahh!', true],
    ['hm', true],
    ['hmm', true],
    ['mm', true],
    ['mmm', true],
    ['m', false],
    ['u', false],
    ['h', false],
    ['um-hum', false],
    ['umbrella', false],
    ['hum', false],
    ['era', false],
    ['aha', false],
    ['the', false],
    ['', false],
    ['...', false],
  ])('%j → %s', (token, expected) => expect(isFillerToken(token)).toBe(expected));
});

describe('findFillers', () => {
  it('finds filler tokens by word id', () => {
    expect(findFillers(words('So', '[um]', 'dashboards', 'hide', '[uh]', 'things.'))).toEqual([
      { wordId: 1, kind: 'filler' },
      { wordId: 4, kind: 'filler' },
    ]);
  });
  it('counts the second of a repeated word, ignoring case and punctuation', () => {
    expect(findFillers(words('the', 'The,', 'team'))).toEqual([{ wordId: 1, kind: 'repetition' }]);
    expect(findFillers(words('I', 'I', 'think'))).toEqual([{ wordId: 1, kind: 'repetition' }]);
  });
  it('counts each extra repeat once', () => {
    expect(findFillers(words('the', 'the', 'the', 'end'))).toEqual([
      { wordId: 1, kind: 'repetition' },
      { wordId: 2, kind: 'repetition' },
    ]);
  });
  it('counts "um um" as two fillers, not a filler plus a repetition', () => {
    expect(findFillers(words('um', 'um', 'so'))).toEqual([
      { wordId: 0, kind: 'filler' },
      { wordId: 1, kind: 'filler' },
    ]);
  });
  it('does not call a repeat across a filler, or two punctuation-only tokens, a repetition', () => {
    expect(findFillers(words('the', 'um', 'the', '—', '—'))).toEqual([{ wordId: 1, kind: 'filler' }]);
  });
  it('uses the word ids it was given, not positions', () => {
    expect(findFillers([{ id: 7, text: 'uh' }])).toEqual([{ wordId: 7, kind: 'filler' }]);
  });
});

describe('fillerBand: good < 2, ok 2–4, flag > 4', () => {
  it.each([
    [0, 'good'],
    [1.99, 'good'],
    [2, 'ok'],
    [4, 'ok'],
    [4.01, 'flag'],
  ])('%s/min → %s', (perMin, band) => expect(fillerBand(perMin)).toBe(band));
});

describe('fillerMetrics', () => {
  it('divides by the speech length in minutes', () => {
    const m = fillerMetrics(words('um', 'so', 'uh', 'yes', 'yes'), 30_000);
    expect(m.count).toBe(3);
    expect(m.perMin).toBe(6);
    expect(m.band).toBe('flag');
  });
});
