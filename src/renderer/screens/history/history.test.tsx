import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionRow, SessionStatus } from '@shared/bridge-contract/bridge-contract';
import type { ProgressSummary } from '@core/progress/progress';
import { Home } from '../home/home';
import { HistoryList, openTarget, ScoreTrends, TrendCards } from './history';

const row = (over: Partial<SessionRow>): SessionRow => ({
  id: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e',
  createdAt: Date.UTC(2026, 10, 16, 9, 30),
  mode: 'off-the-cuff',
  topicId: 'placeholder',
  speechSecs: 60,
  durationMs: 61_900,
  status: 'recorded',
  attempt: 1,
  retryOf: null,
  nextFocus: null,
  overall: null,
  ...over,
});

describe('HistoryList', () => {
  it('shows topic, mode and duration, and replays through media:// by id', () => {
    const html = renderToStaticMarkup(<HistoryList rows={[row({})]} onDelete={() => {}} onOpen={() => {}} />);
    expect(html).toContain('Off the cuff');
    expect(html).toContain('1:01');
    expect(html).toContain('src="media://session/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e/recording.webm"');
    expect(html).not.toContain('Too short');
  });
  it('flags a too-short speech in words, without rounding it up to 15 s', () => {
    const html = renderToStaticMarkup(<HistoryList rows={[row({ status: 'too_short', durationMs: 14_999 })]} onDelete={() => {}} onOpen={() => {}} />);
    expect(html).toContain('Too short to analyse');
    expect(html).toContain('0:14');
  });
  it('a retry says which attempt it is, and each row names its next focus in words', () => {
    const html = renderToStaticMarkup(
      <HistoryList rows={[row({ attempt: 2, nextFocus: 'hesitation' }), row({ id: 'b', nextFocus: null })]} onDelete={() => {}} onOpen={() => {}} />,
    );
    expect(html).toContain('(attempt 2)');
    expect(html.match(/attempt/g)).toHaveLength(1); // a first attempt says nothing
    expect(html).toContain('<td>Hesitation pauses mid-sentence</td>');
  });
  it('shows the overall to one decimal, and a dash that says “No score” when there is none', () => {
    const html = renderToStaticMarkup(<HistoryList rows={[row({ overall: 6.7 }), row({ id: 'b', overall: 7 }), row({ id: 'c' })]} onDelete={() => {}} onOpen={() => {}} />);
    expect(html).toContain('<strong>6.7</strong>');
    expect(html).toContain('<strong>7.0</strong>');
    expect(html).toContain('<span aria-hidden="true">—</span><span class="visually-hidden">No score</span>');
  });
  it('shows an unknown length when the app closed mid-recording', () => {
    const html = renderToStaticMarkup(<HistoryList rows={[row({ durationMs: null })]} onDelete={() => {}} onOpen={() => {}} />);
    expect(html).toContain('Length unknown');
  });

  it('an abandoned research session says so and offers Delete only: no replay, no Analyse or Report', () => {
    const html = renderToStaticMarkup(<HistoryList rows={[row({ status: 'abandoned', durationMs: null })]} onDelete={() => {}} onOpen={() => {}} />);
    expect(html).toContain('Not recorded · notes kept');
    expect(html).toContain('>Delete</button>');
    expect(html).not.toMatch(/>(Analyse|Report)<\/button>|<audio/);
    expect(openTarget('abandoned')).toBeNull();
  });

  // A finished report must never go back through the pipeline: a dead sidecar would turn local_ready into failed.
  it.each<[SessionStatus, string, string]>([
    ['local_ready', 'report', 'Report'],
    ['too_short', 'report', 'Report'],
    ['recorded', 'processing', 'Analyse'],
    ['failed', 'processing', 'Analyse'],
    ['analysing', 'processing', 'Analyse'],
  ])('a %s speech opens in %s, with a %s button', (status, screen, label) => {
    expect(openTarget(status)).toEqual({ screen, label });
    expect(renderToStaticMarkup(<HistoryList rows={[row({ status })]} onDelete={() => {}} onOpen={() => {}} />)).toContain(`>${label}</button>`);
  });
});

describe('TrendCards', () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const none = { overall: [], delivery: [], voice: [], vocabulary: [], content: [], focus: [], structure: [] };
  const trends = { sessions: 3, wpm: [120, 150, 142], fillersPerMin: [6.4, 4, 3.1], pitchSdSt: [1.8, 2.6], eyeContactPct: [71], scores: none };
  it('shows the latest value and how it moved since the oldest; eye contact says how many camera speeches it used', () => {
    const html = text(renderToStaticMarkup(<TrendCards trends={trends} />));
    expect(html).toContain('Fillers per minute 3.1 down from 6.4');
    expect(html).toContain('Pace (wpm) 142 in the good band');
    expect(html).toContain('Pitch variation (st) 2.6 up from 1.8');
    expect(html).toContain('Eye contact 71% 1 camera speech');
  });
  it('each sparkline has its numbers as text', () => {
    const html = renderToStaticMarkup(<TrendCards trends={trends} />);
    expect(html).toContain('aria-label="Fillers per minute over the last 3 speeches: 6.4, 4.0, 3.1"');
  });
  it('no camera speeches: eye contact says so, with no number', () => {
    expect(text(renderToStaticMarkup(<TrendCards trends={{ ...trends, eyeContactPct: [] }} />))).toContain('Eye contact – No camera speeches yet');
  });
});

describe('score trends on History and the line on Home', () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const scores = { overall: [6.1, 5.8, 6.7], delivery: [6, 8], voice: [5, 5], vocabulary: [3], content: [], focus: [], structure: [] };
  const trends = { sessions: 3, wpm: [120, 150, 142], fillersPerMin: [6.4, 4, 3.1], pitchSdSt: [], eyeContactPct: [], scores };
  it('the overall, how it moved since the oldest in the window, and a trend per score that has one', () => {
    const html = text(renderToStaticMarkup(<ScoreTrends trends={trends} />));
    expect(html).toContain('Overall 6.7 / 10 up from 6.1');
    expect(html).toContain('Delivery 8 / 10 up from 6');
    expect(html).toContain('Voice 5 / 10 Vocabulary'); // unchanged: no "up from"
    expect(html).not.toMatch(/Content|Focus|Structure/);
  });
  it('no coached speech yet: no overall at all, not a 0', () => {
    expect(text(renderToStaticMarkup(<ScoreTrends trends={{ ...trends, scores: { ...scores, overall: [] } }} />))).not.toContain('Overall');
  });
  const home = (progress: ProgressSummary) =>
    text(
      renderToStaticMarkup(
        <Home
          settings={{ cameraOn: false, category: 'mix', speechSecs: { 'off-the-cuff': 60, 'deep-research': 60 }, researchSecs: 600 }}
          progress={progress}
          onChange={() => {}}
          onSpin={() => {}}
        />,
      ),
    );
  it('Home says the overall and how it moved; before any coached speech, fillers instead', () => {
    expect(home({ streak: 1, trends, workOnNext: null })).toContain('Last 3 speeches · overall 6.7, up from 6.1');
    expect(home({ streak: 1, trends: { ...trends, scores: { ...scores, overall: [] } }, workOnNext: null })).toContain('Last 3 speeches · fillers 3.1 / min, down from 6.4');
  });
});
