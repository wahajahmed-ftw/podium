import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CoachResult, Metrics, SessionBundle } from '@shared/bridge-contract/bridge-contract';
import type { CoachFeedback } from '@core/coaching/coaching';
import type { LocalReport } from '@core/local-report/local-report';
import { THRESHOLDS_VERSION } from '@core/thresholds/thresholds';
import { ReportView } from './report';

const SESSION = { id: 'x', createdAt: 0, mode: 'off-the-cuff', topicId: 'placeholder', speechSecs: 60, durationMs: 60_000, status: 'local_ready', attempt: 1, retryOf: null, nextFocus: null, overall: null } as const;
const words = ['So', '[um]', 'the', 'the', 'end'].map((text, i) => ({ id: 10 + i, text, startMs: i * 500, endMs: i * 500 + 400 }));
const metrics: Metrics = {
  thresholdsVersion: THRESHOLDS_VERSION,
  durationMs: 45_000,
  fillers: { count: 2, perMin: 2.6666666, band: 'ok', hits: [{ wordId: 11, kind: 'filler' }, { wordId: 13, kind: 'repetition' }] },
  pace: { wpm: 141.6, band: 'good', speakingMs: 40_000, series: [130, 150, 0], slowStart: true, firstWordMs: 4200 },
  pauses: {
    noiseFloor: 0.003,
    quietBelow: 0.02,
    pauses: [
      { afterWordId: 10, startMs: 400, endMs: 1800, kind: 'hesitation' },
      { afterWordId: 12, startMs: 1400, endMs: 3600, kind: 'long-pause' },
      { afterWordId: 13, startMs: 1900, endMs: 4100, kind: 'long-hesitation' },
    ],
    longCount: 2,
    clusters: [],
  },
  pitch: { sdSt: 1.94, band: 'flat', flatStretches: [{ startMs: 31_400, endMs: 40_050 }] },
  face: null,
  unavailable: {},
};
const localReport: LocalReport = {
  strength: { key: 'quick_start', title: 'A quick start', detail: 'You were speaking within 3 seconds:', evidence: [{ startWordId: 10, endWordId: 12 }] },
  fixes: [
    { key: 'hesitation', title: 'Hesitation mid-sentence', detail: 'You stalled once.', tryThis: 'Pause silently.', evidence: [{ startWordId: 11, endWordId: 13 }] },
    { key: 'fillers', title: 'Too many fillers', detail: '6.0 a minute.', tryThis: 'Close your mouth.', evidence: [{ startWordId: 13, endWordId: 14 }, { startWordId: 10, endWordId: 10 }] },
  ],
  nextFocus: { key: 'hesitation', drill: 'Finish each sentence before you pause.' },
};
const bundle: SessionBundle = { session: SESSION, transcript: words, metrics, localReport, coach: null, claudeInput: null, coaching: false, coachTypicalMs: 20_000 };
const render = (b: SessionBundle) => renderToStaticMarkup(<ReportView bundle={b} onSeek={() => {}} onReanalyse={() => {}} onCoach={() => {}} />);
const chip = (html: string, label: string) => html.match(new RegExp(`<div class="metric[^>]*><span class="metric-label">${label}</span>.*?</div>`))?.[0] ?? '';
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
/** Text as read, with a space where a heading, paragraph or quote part ends. */
const read = (html: string) => text(html.replace(/<\/(h2|h3|p|span|blockquote)>/g, ' $&')).trim();

describe('ReportView: the camera rows', () => {
  const face: NonNullable<Metrics['face']> = {
    delegate: 'GPU', calibrated: true, fps: 15, faceLost: [], smiles: [{ startMs: 500, endMs: 1400 }], headTilts: [],
    headMovement: { sdDeg: 3.6, band: 'natural' }, expressiveness: { sd: 0.02, band: 'low' }, framing: 'low',
    eyeContactPct: 71, eyeContactBand: 'good', longestLookAwayMs: 4000,
    lookAways: [{ startMs: 12_000, endMs: 15_000, duringPause: true }, { startMs: 44_000, endMs: 48_000, duringPause: false }],
  };
  it('camera off: no eye contact, no head movement, no strip', () => {
    expect(read(render(bundle))).not.toMatch(/Eye contact|Head movement|Facing the camera/);
  });
  it('camera on: eye contact and head movement chips, and look-aways shaded and placed on the strip, tagged pause or mid-sentence', () => {
    const html = render({ ...bundle, metrics: { ...metrics, face } });
    expect(text(chip(html, 'Eye contact'))).toBe('Eye contact 71% ● good');
    expect(text(chip(html, 'Head movement'))).toBe('Head movement 4° ● natural');
    const strip = html.match(/<div class="facing-strip".*?<\/div>/)![0];
    // 0–12 s facing, 12–15 away, 15–44 facing, 44–48 away, then facing to the end (45 s): the flex values are the ms
    expect([...strip.matchAll(/<span( class="away")? style="flex:(\d+)"/g)].map((m) => `${m[1] ? 'away' : 'facing'} ${m[2]}`)).toEqual([
      'facing 12000', 'away 3000', 'facing 29000', 'away 4000',
    ]);
    expect(read(html)).toContain('Orange = looked away (0:12 during a pause, which is fine; 0:44 mid-sentence)');
    expect(read(html)).toContain('Framing: lower than at calibration · Expressiveness: your brows and smile barely moved · 1 smile');
  });
  it('the camera was on but its data failed: eye contact says why', () => {
    const html = render({ ...bundle, metrics: { ...metrics, unavailable: { face: 'Camera analysis failed: No camera frames were recorded.' } } });
    expect(text(chip(html, 'Eye contact'))).toBe('Eye contact unavailable Camera analysis failed: No camera frames were recorded.');
  });
});

describe('ReportView: the local report', () => {
  it('quotes the strength’s exact words by id, with the start time on a replay button', () => {
    const html = render(bundle);
    const strength = html.match(/<section[^>]*aria-labelledby="strength".*?<\/section>/)![0];
    expect(read(strength)).toContain('What worked From the app’s measurements A quick start. You were speaking within 3 seconds: “So [um] the” 0:00');
    expect(strength).toContain('aria-label="Play from 0:00"');
  });
  it('numbers the fixes in order, each quote with fillers marked and its own time, then the Try line', () => {
    const fixes = render(bundle).match(/<section[^>]*aria-labelledby="fixes".*?<\/section>/)![0];
    expect(read(fixes)).toContain(
      'Two things to fix From the app’s measurements 1. Hesitation mid-sentence You stalled once. “[um] the the” 0:00 Try: Pause silently. ' +
        '2. Too many fillers 6.0 a minute. “the end” 0:01 “So” 0:00 Try: Close your mouth.',
    );
    expect(fixes).toContain('<mark>[um]</mark>');
    expect(fixes).toContain('aria-label="Play from 0:01"'); // word 13 starts at 1.5 s
  });
  it('keeps the fixed order: scorecard, strength, fixes, transcript; then next focus and the numbers', () => {
    const html = read(render(bundle));
    const at = ['Overall', 'What worked', 'things to fix', 'Transcript', 'Next focus Finish each sentence before you pause.', 'The numbers'].map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toContain('Scores (1–5)'); // the old 1–5 line is gone
  });
  it('nothing to fix and no strength: neither card, and no next focus', () => {
    const html = read(render({ ...bundle, localReport: { strength: null, fixes: [], nextFocus: null } }));
    expect(html).not.toMatch(/What worked|to fix|Next focus/);
    expect(html).toContain('The numbers');
  });
  it('a report made before the local report existed offers an update instead', () => {
    const html = render({ ...bundle, localReport: null });
    expect(html).toContain('Update report');
    expect(html).not.toContain('What worked');
  });
  it('the flat-voice moment moves into the fixes when the monotone fix quotes it, so it is not shown twice', () => {
    const monotone = { key: 'monotone' as const, title: 'Flat voice', detail: '', tryThis: '', evidence: [{ startWordId: 12, endWordId: 14 }] };
    expect(render({ ...bundle, localReport: { ...localReport, fixes: [monotone] } })).not.toContain('Pitch barely moved');
  });
});

describe('ReportView: a retry against its earlier attempt', () => {
  const nextFocus = (html: string) => read((html.match(/<section class="card next-focus".*?<\/section>/)?.[0] ?? '').replace(/<\/?(ul|li)>/g, ' '));
  const earlier: SessionBundle = {
    ...bundle,
    session: { ...SESSION, attempt: 1 },
    metrics: { ...metrics, fillers: { ...metrics.fillers, perMin: 5 }, pace: { ...metrics.pace, wpm: 120.4 }, pitch: null },
  };
  const retry = { ...bundle, session: { ...SESSION, attempt: 2, retryOf: 'y' } };
  const renderRetry = (previous: SessionBundle | null, current: SessionBundle = retry) =>
    renderToStaticMarkup(<ReportView bundle={current} previous={previous} onSeek={() => {}} onReanalyse={() => {}} onCoach={() => {}} onRetry={() => {}} />);

  it('compares each metric both attempts measured, before → after, and leaves out one the earlier attempt lacks', () => {
    const html = nextFocus(renderRetry(earlier));
    expect(html).toContain('Attempt 2 vs 1: fillers 5.0 → 2.7 per min pace 120 → 142 wpm Retry this topic');
    expect(html).not.toMatch(/voice|pitch|eye contact|overall/);
  });
  it('both attempts coached: the overall alone', () => {
    const ok = { coach: { outcome: 'ok', feedback } } as const;
    // Earlier: delivery 6, no voice, Claude 3/7/8/6 → 545 / 90 = 6.06; now delivery 8, voice 5 → 6.45.
    expect(nextFocus(renderRetry({ ...earlier, ...ok }, { ...retry, ...ok }))).toBe(
      'Next focus End on your point, then stop. Attempt 2 vs 1: overall 6.1 → 6.5 Retry this topic',
    );
  });
  it('with no earlier attempt to compare (deleted, or not analysed) the card keeps the focus and Retry, without a comparison', () => {
    expect(nextFocus(renderRetry(null))).toBe('Next focus Finish each sentence before you pause. Retry this topic');
  });
  // A muted mic measures 0 wpm and 0 fillers: compared, it would read as a huge change either way.
  it('no comparison when either attempt heard no speech', () => {
    expect(nextFocus(renderRetry({ ...earlier, transcript: [] }))).toBe('Next focus Finish each sentence before you pause. Retry this topic');
    expect(nextFocus(renderRetry(earlier, { ...retry, transcript: [] }))).toBe('Next focus Finish each sentence before you pause. Retry this topic');
  });
});

describe('ReportView: the numbers', () => {
  it('shows fillers per minute to one decimal, the band in words, and the band edges on hover', () => {
    const html = chip(render(bundle), 'Fillers');
    expect(text(html)).toContain('Fillers 2.7/min');
    expect(html).toContain('● ok');
    expect(html).toContain('title="good &lt; 2, ok 2–4, flag &gt; 4 per minute"');
  });
  it('shows pace in whole WPM with its band, edges on hover, and a slow start', () => {
    const html = render(bundle);
    expect(text(chip(html, 'Pace'))).toContain('Pace 142 wpm');
    expect(chip(html, 'Pace')).toContain('band-good');
    expect(chip(html, 'Pace')).toContain('title="good 120–165, ok 90–120 or 165–180, flag &lt; 90 or &gt; 180 wpm"');
    expect(html).toContain('Slow start: first word at 0:04');
    expect(html).toContain('aria-label="Pace every 15 s: 130, 150, 0 wpm"');
    expect(render({ ...bundle, metrics: { ...metrics, pace: { ...metrics.pace, slowStart: false, firstWordMs: 400 } } })).not.toContain('Slow start');
  });
  it('counts long pauses of both kinds, beats and hesitations apart, and shows pitch variation to one decimal, flat in the flag colour', () => {
    const html = render(bundle);
    expect(text(chip(html, 'Long pauses'))).toContain('Long pauses 2 · 0 deliberate beats · 1 hesitation');
    expect(text(chip(html, 'Pitch variation'))).toContain('Pitch variation 1.9 st');
    expect(chip(html, 'Pitch variation')).toContain('band-flag');
    expect(chip(html, 'Pitch variation')).toContain('● flat');
  });
  it('a flat stretch is a "listen at" moment that replays from its start', () => {
    const html = render(bundle);
    expect(text(html)).toContain('Pitch barely moved 0:31–0:40');
    expect(html).toMatch(/<button[^>]*aria-label="Listen from 0:31"[^>]*>.*?0:31<\/button>/);
  });
  it('marks each beat and hesitation after the word it follows, with its length', () => {
    const transcript = text(render(bundle).match(/<p class="transcript">.*?<\/p>/)![0]);
    expect(transcript).toBe('So 1.4 s pause [um] the 2.2 s long pause the 2.2 s pause end ');
  });
  it('when the signal failed, pace still shows and pauses and pitch say why they are missing', () => {
    const reason = 'Pause and pitch analysis failed: pYIN ran out of memory';
    const html = render({ ...bundle, metrics: { ...metrics, pauses: null, pitch: null, unavailable: { pauses: reason, pitch: reason } } });
    expect(text(html)).toContain('Pace 142 wpm');
    expect(text(chip(html, 'Long pauses'))).toContain(`Long pauses unavailable ${reason}`);
    expect(text(chip(html, 'Pitch variation'))).toContain(`Pitch variation unavailable ${reason}`);
  });
  it('a report made with other thresholds offers an update instead of showing its old numbers', () => {
    const html = render({ ...bundle, metrics: { ...metrics, thresholdsVersion: THRESHOLDS_VERSION - 1 } });
    expect(html).toContain('Update report');
    expect(html).not.toContain('Pace');
    expect(html).toContain('class="transcript"');
  });
  it('marks the filler words by their ids, not their positions', () => {
    const marked = [...render(bundle).matchAll(/<mark><button[^>]*>([^<]*)<\/button><\/mark>/g)].map((m) => m[1]);
    expect(marked).toEqual(['[um]', 'the']);
  });
  it('gives each word a replay time', () => {
    expect(render(bundle)).toContain('title="Replay from 0:01">the</button>');
  });
  it('says a too-short speech is too short instead of showing metrics, and offers Retry this topic', () => {
    const tooShort: SessionBundle = { ...bundle, session: { ...SESSION, status: 'too_short' }, transcript: null, metrics: null, localReport: null };
    const html = renderToStaticMarkup(<ReportView bundle={tooShort} onSeek={() => {}} onReanalyse={() => {}} onCoach={() => {}} onRetry={() => {}} />);
    expect(html).toContain('Too short to analyse');
    expect(html).toContain('>Retry this topic</button>');
    expect(html).not.toContain('Fillers');
  });
});

// Claude's answer after validation: word 10 "So" opens the speech, so it was a context-filler candidate.
const feedback: CoachFeedback = {
  summary: 's',
  strength: { title: 'You land the point', detail: 'Clear.', evidence: [{ startWordId: 14, endWordId: 14 }] },
  fixes: [{ key: 'weak_close', title: 'Close trailed off', detail: 'It faded.', tryThis: 'Stop on the point.', evidence: [{ startWordId: 12, endWordId: 14 }] }],
  contextFillerIds: [10],
  vocabulary: [{ range: { startWordId: 14, endWordId: 14 }, original: 'end', better: ['finish', 'close'], why: 'w' }],
  rewrite: { range: { startWordId: 12, endWordId: 14 }, original: 'the the end', rewritten: 'That is the decision.' },
  structure: { opening: 'ok', body: 'ok', close: 'weak', note: 'n' },
  checkThis: null,
  nextFocus: { key: 'weak_close', drill: 'End on your point, then stop.' },
  ratings: {
    vocabulary: { score: 3, why: 'Leans on vague words.' },
    content: { score: 7, why: 'One strong point.' },
    focus: { score: 8, why: 'Stayed on topic.' },
    structure: { score: 6, why: 'The close trailed off.' },
  },
};
const coached = (coach: CoachResult | null, extra: Partial<SessionBundle> = {}) =>
  renderToStaticMarkup(
    <ReportView bundle={{ ...bundle, coach, claudeInput: '{"promptVersion": "coach-v2"}', ...extra }} onSeek={() => {}} onReanalyse={() => {}} onCoach={() => {}} onRetry={() => {}} />,
  );
const section = (html: string, label: string) => read(html.match(new RegExp(`<section[^>]*aria-label(?:ledby)?="${label}".*?</section>`))?.[0] ?? '');
const scorecard = (html: string) => section(html, 'scorecard');
const status = (html: string) => section(html, 'Coaching status');

describe('ReportView: the scorecard', () => {
  it('measured rows give the score and the reason from the same metrics: delivery from pace, fillers and hesitations; voice from pitch', () => {
    const card = scorecard(coached({ outcome: 'ok', feedback }));
    // Both mid-sentence pauses (1.4 s and 2.2 s) count as stalls; the Numbers chip's "1 hesitation" is the 1–2 s kind only, so a different word.
    expect(card).toContain('Delivery 8 / 10 Pace 142 wpm, in range; fillers 2.7 / min; 2 mid-sentence stalls. measured');
    expect(card).toContain('Voice 5 / 10 Pitch flat 1.9 st; one flat stretch at 0:31–0:40. measured');
    expect(card).not.toContain('Eye contact');
  });
  it('camera on adds eye contact, and the overall says it weighs seven scores', () => {
    const face: NonNullable<Metrics['face']> = {
      delegate: 'GPU', calibrated: true, fps: 15, faceLost: [], smiles: [], headTilts: [], headMovement: null, expressiveness: null, framing: 'centred',
      eyeContactPct: 71, eyeContactBand: 'good', longestLookAwayMs: 3000,
      lookAways: [{ startMs: 12_000, endMs: 15_000, duringPause: true }, { startMs: 30_000, endMs: 33_000, duringPause: false }],
    };
    const card = scorecard(coached({ outcome: 'ok', feedback }, { metrics: { ...metrics, face } }));
    expect(card).toContain('Eye contact (camera on) 7 / 10 Facing the camera 71% of the time; looked away once mid-sentence. measured');
    expect(card).toContain('Weighted across all seven scores');
  });
});

describe('ReportView: the coaching states', () => {
  it('ok: the overall and all of Claude’s parts at once — scores with reasons, strength, fixes, next focus, sharper words', () => {
    const html = coached({ outcome: 'ok', feedback });
    // (8·25 + 7·20 + 3·15 + 8·15 + 6·15 + 5·10) / 100 = 6.45
    expect(scorecard(html)).toContain('Overall 6.5 / 10 Weighted across all six scores');
    expect(scorecard(html)).toContain('Vocabulary 3 / 10 Leans on vague words. Claude');
    expect(scorecard(html)).toContain('Structure 6 / 10 The close trailed off. Claude');
    expect(scorecard(html)).not.toContain('need Claude');
    expect(status(html)).toBe('');
    const text = read(html);
    expect(text).toContain('What worked You land the point. Clear. “end”');
    expect(text).toContain('One thing to fix 1. Close trailed off It faded. “the the end” 0:01 Try: Stop on the point.');
    expect(text).not.toMatch(/Hesitation mid-sentence|From the app’s measurements/);
    expect(text).toContain('Next focus End on your point, then stop.');
    expect(html).toContain('class="btn btn-primary"'); // Retry is the jade action again
    const words = html.match(/<section[^>]*aria-labelledby="words".*?<\/section>/)![0];
    expect(words).toContain('<li><s>end</s><svg');
    expect(words).toMatch(/<strong>finish<\/strong><span class="muted">or<\/span><strong>close<\/strong><\/li>/);
    expect(words).toContain('<s>“the the end”</s><strong>“That is the decision.”</strong>');
    expect(words).toContain('<summary>See exactly what was sent to Claude</summary><pre class="sent">{&quot;promptVersion&quot;: &quot;coach-v2&quot;}</pre>');
    expect(words).not.toContain('Re-run');
  });
  it('coaching: the bar in place of the overall, the measured scores only, and no template text that Claude’s would replace', () => {
    const html = coached({ outcome: 'limit', message: 'old' }, { coaching: true, coachTypicalMs: 31_400 });
    expect(scorecard(html)).toContain('Overall Claude is reviewing your speech… Usually about 31 s');
    expect(html).toContain('role="progressbar"');
    expect(scorecard(html)).toMatch(/Delivery 8 \/ 10 .* Voice 5 \/ 10 /);
    expect(scorecard(html)).not.toMatch(/Vocabulary|need Claude|—/);
    const text = read(html);
    expect(text).not.toMatch(/What worked|to fix|A quick start|Hesitation mid-sentence|Next focus|Sharper words|Re-run|old/);
    expect(text).toContain('The numbers');
    expect(text).toContain('Transcript');
    expect(html).toContain('<button type="button" class="btn">Retry this topic</button>'); // the bar is the one jade thing while it runs
  });
  it.each([
    ['limit', '5-hour limit reached ∙ resets 3pm', 'Claude couldn’t coach this one: usage limit reached. 5-hour limit reached ∙ resets 3pm Re-run coaching'],
    ['auth', 'Not logged in.', 'Claude isn’t signed in, so it couldn’t coach this one. Not logged in. Re-run coaching'],
    ['error', 'claude exited with code 1.', 'Claude couldn’t coach this one. claude exited with code 1. Re-run coaching'],
  ] as const)('%s: the fallback view says why, offers Re-run, and keeps the measured report', (outcome, message, says) => {
    const html = coached({ outcome, message });
    expect(status(html)).toBe(says);
    expect(scorecard(html)).toContain('Overall — / 10 Needs Claude');
    expect(scorecard(html)).toContain('Overall, Vocabulary, Content, Focus, Structure need Claude');
    expect(read(html)).toContain('What worked From the app’s measurements A quick start.');
    expect(read(html)).not.toContain('Sharper words');
  });
  it('a failed re-run that kept the last good coaching: the notice and Re-run, with that coaching and its scores still shown', () => {
    const html = coached({ outcome: 'limit', message: 'resets 3pm', feedback });
    expect(status(html)).toBe('Claude couldn’t coach this one: usage limit reached. resets 3pm The coaching below is from the last run that worked. Re-run coaching');
    expect(scorecard(html)).toContain('Overall 6.5 / 10');
    expect(read(html)).toContain('What worked You land the point.');
    expect(read(html)).toContain('Sharper words');
  });
  it('falls back to the local strength and fixes, tagged as the app’s, when Claude’s were dropped by validation', () => {
    const html = read(coached({ outcome: 'ok', feedback: { ...feedback, strength: null, fixes: [] } }));
    expect(html).toContain('What worked From the app’s measurements A quick start.');
    expect(html).toContain('Two things to fix From the app’s measurements 1. Hesitation mid-sentence');
    expect(html).toContain('Next focus End on your point, then stop.');
  });
  it('coached before scores out of 10 (coach-v1): keeps its coaching, has no overall, and offers Re-run', () => {
    const html = coached({ outcome: 'ok', feedback: { ...feedback, ratings: undefined, scores: { clarity: 4 } } as never });
    expect(status(html)).toBe('Coached before scores out of 10. Re-run coaching');
    expect(scorecard(html)).toContain('Needs Claude');
    expect(read(html)).toContain('What worked You land the point.');
  });
  it('shows confirmed context fillers apart from the um/uh count', () => {
    const html = coached({ outcome: 'ok', feedback });
    expect(text(html)).toContain('+1 context filler (“so”) confirmed by Claude, counted separately.');
    expect(text(chip(html, 'Fillers'))).toContain('Fillers 2.7/min');
    expect(text(coached({ outcome: 'ok', feedback: { ...feedback, contextFillerIds: [] } }))).not.toContain('context filler');
  });
  it('a speech never coached offers Run coaching; one with no words has no scorecard and no coaching at all', () => {
    expect(status(render(bundle))).toBe('Coaching has not run for this speech. Run coaching');
    const silent = render({ ...bundle, transcript: [] });
    expect(status(silent)).toBe('');
    expect(scorecard(silent)).toBe('');
  });
});
