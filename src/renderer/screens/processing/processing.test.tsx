import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CoachStep, failureOf, onCoachDone, type CoachWait, type Stages } from './processing';

const stages = (over: Partial<Stages>): Stages => ({
  decode: { status: 'done' },
  transcribe: { status: 'done' },
  signal: { status: 'done' },
  face: { status: 'skipped' },
  metrics: { status: 'running' },
  localReport: { status: 'pending' },
  ...over,
});

describe('failureOf: when Processing says the analysis failed', () => {
  it('a failed transcription is a failure', () => {
    // shown at once, while signal is still running and metrics still waiting
    expect(failureOf(stages({ transcribe: { status: 'failed', error: 'No model' }, signal: { status: 'running' }, metrics: { status: 'pending' } }))).toBe(
      'No model',
    );
  });
  it('a failed signal on a first analysis is not: metrics runs and the report still comes', () => {
    expect(failureOf(stages({ signal: { status: 'failed', error: 'pYIN failed' }, metrics: { status: 'running' } }))).toBeUndefined();
    expect(failureOf(stages({ signal: { status: 'failed', error: 'pYIN failed' }, metrics: { status: 'done' } }))).toBeUndefined();
  });
  it('a failed signal that made metrics skip (a re-run of a finished report) is, so Processing does not wait forever', () => {
    expect(failureOf(stages({ signal: { status: 'failed', error: 'pYIN failed' }, metrics: { status: 'skipped' } }))).toBe('pYIN failed');
  });
});

describe('CoachStep: the last step, Claude’s coaching', () => {
  const html = (coach: CoachWait) => renderToStaticMarkup(<CoachStep coach={coach} onSkip={() => {}} />);
  it('waits with no bar until coaching starts', () => {
    expect(html(undefined)).toContain('waiting');
    expect(html(undefined)).not.toMatch(/progressbar|Skip/);
  });
  it('while coaching: the bar, the usual time from their last runs, and a way to skip the wait', () => {
    const running = html({ typicalMs: 31_400, done: false });
    expect(running).toContain('role="progressbar"');
    expect(running).toContain('Usually about 31 s');
    expect(running).toContain('>Skip, show measurements now</button>');
  });
  it('done: the bar is full and there is nothing left to skip', () => {
    const done = html({ typicalMs: 20_000, done: true });
    expect(done).toContain('aria-valuenow="100"');
    expect(done).not.toContain('Skip');
  });
});

describe('onCoachDone: how the wait ends', () => {
  it('success fills the bar first; a limit, lost login or error opens the fallback at once, never a full bar', () => {
    expect(onCoachDone('ok')).toBe('fill');
    for (const outcome of ['limit', 'auth', 'error'] as const) expect(onCoachDone(outcome)).toBe('open');
  });
});
