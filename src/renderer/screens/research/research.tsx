import { useEffect, useRef, useState } from 'react';
import { MAX_NOTES_CHARS } from '@shared/bridge-contract/bridge-contract';
import { categoryLabel, type Topic } from '@core/topics/topics';
import { bridge } from '../../bridge/bridge';
import { AppHeader } from '../../components/app-header/app-header';
import { formatClock } from '../../components/timer-ring/timer-ring';

/** Running: an absolute deadline (no drift). Paused: the time that was left. */
export type ResearchTimer = { deadline: number } | { leftMs: number };

export const startTimer = (ms: number, now: number): ResearchTimer => ({ deadline: now + ms });
export const remainingMs = (t: ResearchTimer, now: number): number => ('deadline' in t ? Math.max(0, t.deadline - now) : t.leftMs);
export const pause = (t: ResearchTimer, now: number): ResearchTimer => ({ leftMs: remainingMs(t, now) });
export const resume = (t: ResearchTimer, now: number): ResearchTimer => startTimer(remainingMs(t, now), now);
export const addMinute = (t: ResearchTimer, now: number): ResearchTimer =>
  'deadline' in t ? startTimer(remainingMs(t, now) + 60_000, now) : { leftMs: t.leftMs + 60_000 };

/** What the clock shows. At zero it says so and waits: the speech starts only when they say they are ready. */
export function researchClock(t: ResearchTimer, now: number): { label: string; timesUp: boolean } {
  const secs = Math.ceil(remainingMs(t, now) / 1000);
  return secs > 0 ? { label: formatClock(secs).padStart(5, '0'), timesUp: false } : { label: "Time's up", timesUp: true };
}

const SAVE_AFTER_MS = 600;

/** Deep research: a pausable timer, notes that save as they type, search buttons that open their browser, and the talking points. */
export function Research({
  topic,
  sessionId,
  researchSecs,
  speechSecs,
  onReady,
  onLeave,
}: {
  topic: Topic;
  sessionId: string;
  researchSecs: number;
  speechSecs: number;
  onReady: () => void;
  onLeave: () => void;
}) {
  const [timer, setTimer] = useState<ResearchTimer>(() => startTimer(researchSecs * 1000, Date.now()));
  const [now, setNow] = useState(Date.now);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(tick);
  }, []);

  const save = (text: string) =>
    bridge()
      .invoke('session.saveNotes', { sessionId, text })
      .then(
        () => setError(null),
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      );
  const edit = (text: string) => {
    setNotes(text);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => void save(text), SAVE_AFTER_MS);
  };
  const ready = async () => {
    clearTimeout(pending.current);
    await save(notes);
    onReady();
  };
  /** Back to Home without speaking: the session is deleted, or kept as `abandoned` with its notes. */
  const leave = async () => {
    if (notes.trim() && !confirm('Leave research? Your notes stay in History.')) return;
    clearTimeout(pending.current);
    try {
      await bridge().invoke('session.saveNotes', { sessionId, text: notes });
      await bridge().invoke('session.abandon', { sessionId });
      onLeave();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const search = (engine: 'wikipedia' | 'scholar') =>
    bridge()
      .invoke('research.search', { engine, topicId: topic.id })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));

  const clock = researchClock(timer, now);
  const paused = !('deadline' in timer);
  return (
    <>
      <AppHeader>
        <span className="row">
          <span className="hint">Deep research · speak for {formatClock(speechSecs)}</span>
          <button type="button" className="link-btn back" onClick={() => void leave()}>
            ‹ Back to home
          </button>
        </span>
      </AppHeader>
      <main className="screen research">
        <div className="research-main">
          <div className="page-title">
            <span className="hint">{categoryLabel(topic.category)} · concept</span>
            <h1>{topic.text}</h1>
          </div>
          <div className="notes">
            <label htmlFor="notes">Your notes</label>
            <textarea id="notes" rows={11} maxLength={MAX_NOTES_CHARS} value={notes} onChange={(e) => edit(e.target.value)} />
            {error ? (
              <p role="alert">Notes not saved: {error}</p>
            ) : (
              <span className="hint">Saved automatically. Notes stay on your Mac and are hidden while you speak.</span>
            )}
          </div>
        </div>
        <aside className="research-aside">
          <div className="timer">
            <div className="research-clock" role="timer" aria-live={clock.timesUp ? 'polite' : 'off'}>
              <span className="clock">{clock.label}</span>
              <span className="muted">{clock.timesUp ? 'start when you’re ready' : paused ? 'paused' : 'left'}</span>
            </div>
            <div className="row">
              <button type="button" className="btn" onClick={() => setTimer((t) => ('deadline' in t ? pause : resume)(t, Date.now()))}>
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="btn" onClick={() => setTimer((t) => addMinute(t, Date.now()))}>
                +1 min
              </button>
            </div>
          </div>
          <section className="link-list" aria-labelledby="look-it-up">
            <h2 id="look-it-up">Look it up</h2>
            {(['wikipedia', 'scholar'] as const).map((engine) => (
              <button key={engine} type="button" className="link-row" onClick={() => void search(engine)}>
                {engine === 'wikipedia' ? 'Search Wikipedia' : 'Search Google Scholar'}
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M7 17 17 7" />
                  <path d="M8 7h9v9" />
                </svg>
              </button>
            ))}
          </section>
          <section className="link-list" aria-labelledby="talking-points">
            <h2 id="talking-points">Talking points</h2>
            <ol>
              {topic.talkingPoints.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ol>
          </section>
          <button type="button" className="btn btn-primary btn-large" onClick={() => void ready()}>
            I’m ready, start speaking
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12h14" />
              <path d="M13 6l6 6-6 6" />
            </svg>
          </button>
        </aside>
      </main>
    </>
  );
}
