import { useEffect, useState } from 'react';
import { STAGES, type CoachOutcome, type StageName, type StageStatus } from '@shared/bridge-contract/bridge-contract';
import { bridge } from '../../bridge/bridge';
import { CoachBar } from '../../components/coach-bar/coach-bar';

const LABEL: Record<StageName, string> = {
  decode: 'Extracting audio',
  transcribe: 'Transcribing every word, ums included',
  signal: 'Measuring pauses and pitch',
  face: 'Reading camera data',
  metrics: 'Counting fillers and pace',
  localReport: 'Building your report',
};
/** On a first analysis a failure here only leaves pauses and pitch, or the camera part, out of the report. */
const OPTIONAL: StageName[] = ['signal', 'face'];
const STATE: Record<StageStatus, { icon: keyof typeof ICON; word: string }> = {
  pending: { icon: 'waiting', word: 'waiting' },
  running: { icon: 'running', word: 'running' },
  done: { icon: 'done', word: 'done' },
  cached: { icon: 'done', word: 'done (kept from last time)' },
  skipped: { icon: 'waiting', word: 'skipped' },
  failed: { icon: 'failed', word: 'failed' },
};
const ICON = {
  done: <path d="M5 12l5 5 9-10" strokeWidth="2.4" />,
  running: <path d="M12 3a9 9 0 1 0 9 9" strokeWidth="2.4" />,
  waiting: <circle cx="12" cy="12" r="8" strokeWidth="2" />,
  failed: <path d="M6 6l12 12M18 6 6 18" strokeWidth="2.4" />,
};
const Icon = ({ name }: { name: keyof typeof ICON }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICON[name]}
  </svg>
);
export type Stages = Record<StageName, { status: StageStatus; error?: string }>;

/** The failure to show, if the analysis won't reach the report: any required stage failing, or an optional one when metrics was
 * skipped for it (a re-run of a finished report keeps the old report rather than one with holes). */
export const failureOf = (stages: Stages): string | undefined =>
  STAGES.map((s) => ({ s, ...stages[s] })).find(({ s, status }) => status === 'failed' && (!OPTIONAL.includes(s) || stages.metrics.status === 'skipped'))
    ?.error;
/** When coaching ends: success fills the bar, then the report opens; a failure opens the fallback at once, the bar left where it was. */
export const onCoachDone = (outcome: CoachOutcome): 'fill' | 'open' => (outcome === 'ok' ? 'fill' : 'open');
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Claude's coaching, after the local report: waiting until it starts, then the bar; `done` fills it. */
export type CoachWait = { typicalMs: number; done: boolean } | undefined;
export function CoachStep({ coach, onSkip }: { coach: CoachWait; onSkip: () => void }) {
  const status = !coach ? 'pending' : coach.done ? 'done' : 'running';
  return (
    <li className={`${status} coach-step`}>
      <Icon name={STATE[status].icon} />
      <span className="name">Coaching from Claude</span> <span className="state">{STATE[status].word}</span>
      {coach && (
        <div className="detail">
          <CoachBar typicalMs={coach.typicalMs} done={coach.done} />
          {!coach.done && (
            <button type="button" className="link-btn" onClick={onSkip}>
              Skip, show measurements now
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Per-stage status while main analyses the speech, then Claude's coaching: the complete report
 * opens once coaching ends, whatever its outcome, or at once when there is nothing to coach or they skip the wait.
 */
export function Processing({ sessionId, onReady, onLeave }: { sessionId: string; onReady: () => void; onLeave: () => void }) {
  const [stages, setStages] = useState<Stages>(() => Object.fromEntries(STAGES.map((s) => [s, { status: 'pending' }])) as Stages);
  const [error, setError] = useState<string>();
  const [coach, setCoach] = useState<CoachWait>();

  useEffect(() => {
    let ready = false; // a coach.done from an earlier run (a re-run from the report) must not open the report mid-analysis
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offStage = bridge().on('analysis.stage', (e) => {
      if (e.sessionId === sessionId) setStages((s) => ({ ...s, [e.stage]: { status: e.status, error: e.error } }));
    });
    const offReady = bridge().on('analysis.localReady', (e) => {
      if (e.sessionId !== sessionId) return;
      ready = true;
      // Main queues coaching before this event, so session.get already says whether it is under way.
      bridge()
        .invoke('session.get', { sessionId })
        .then((b) => (b.coaching ? setCoach((c) => c ?? { typicalMs: b.coachTypicalMs, done: false }) : onReady()), onReady);
    });
    const offCoached = bridge().on('coach.done', (e) => {
      if (e.sessionId !== sessionId || !ready) return;
      if (onCoachDone(e.outcome) === 'open') return onReady();
      setCoach((c) => c && { ...c, done: true });
      timer = setTimeout(onReady, 300); // long enough to see the bar fill
    });
    bridge().invoke('analysis.start', { sessionId }).catch((e: unknown) => setError(message(e)));
    return () => {
      offStage();
      offReady();
      offCoached();
      clearTimeout(timer);
    };
  }, [sessionId, onReady]);

  const failed = error ?? failureOf(stages);
  const cancel = () => bridge().invoke('analysis.cancel', { sessionId }).finally(onLeave);
  return (
    <main className="screen processing">
      <div className="page-title">
        <h1>Listening back to your speech</h1>
        <p className="muted">Your report opens when it is ready, with Claude’s coaching.</p>
      </div>
      <ol className="stage-list" aria-label="Analysis steps">
        <li className="done">
          <Icon name="done" />
          <span className="name">Saving the recording</span> <span className="state">done</span>
        </li>
        {STAGES.map((name) => {
          const { status, error: why } = stages[name];
          if (name === 'face' && status === 'skipped') return null; // camera off: the row only shows when it was on
          return (
            <li key={name} className={status}>
              <Icon name={STATE[status].icon} />
              <span className="name">{LABEL[name]}</span> <span className="state">{STATE[status].word}</span>
              {why && <span className="detail">{why}</span>}
            </li>
          );
        })}
        <CoachStep coach={coach} onSkip={onReady} />
      </ol>
      {failed && <p role="alert">Analysis failed: {failed}</p>}
      <div className="actions">
        <p className="hint">Your recording stays on this Mac.</p>
        {failed ? (
          <button type="button" className="btn" onClick={onLeave}>
            History
          </button>
        ) : (
          !coach && (
            <button type="button" className="btn" onClick={cancel}>
              Cancel
            </button>
          )
        )}
      </div>
    </main>
  );
}
