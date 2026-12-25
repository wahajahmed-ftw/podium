import { useCallback, useEffect, useState } from 'react';
import type { Mode, Settings } from '@shared/bridge-contract/bridge-contract';
import { CATEGORIES, CATEGORY_LABELS, categoryLabel, FRAMEWORK_CUES, MODES, topicPool, type CategoryChoice, type Topic } from '@core/topics/topics';
import { bridge } from '../../bridge/bridge';
import { formatClock } from '../../components/timer-ring/timer-ring';

const DIFFICULTY = { 1: 'easy', 2: 'medium', 3: 'hard' } as const;
/** Reel steps, each a little slower: 50 ms + 10 ms per step adds up to about 2.5 s. */
const STEPS = 18;
const stepMs = (i: number) => 50 + 10 * i;

/** The topic category dropdown: on Home and the Off-the-cuff spin. */
export function CategoryPicker({ value, onChange }: { value: CategoryChoice; onChange: (category: CategoryChoice) => void }) {
  return (
    <div className="category">
      <label htmlFor="category">Topics from</label>
      <span className="select">
        <select id="category" value={value} onChange={(e) => onChange(e.target.value as CategoryChoice)}>
          <option value="mix">Mix (everything except Tech &amp; AI)</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}

interface Spin {
  topic: Topic;
  /** Texts the reel passes; the topic sits at index STEPS, with one more after it. */
  reel: string[];
  frame: number;
}

const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];

export function TopicSpin({
  mode,
  settings,
  onCategory,
  onStart,
  onBack,
}: {
  mode: Mode;
  settings: Settings;
  onCategory: (category: CategoryChoice) => void;
  onStart: (topic: Topic) => void;
  onBack: () => void;
}) {
  const [spin, setSpin] = useState<Spin | null>(null);
  const [error, setError] = useState<string | null>(null);

  const next = useCallback(
    async (category: CategoryChoice, skip?: string) => {
      setError(null);
      setSpin(null); // busy from the click on, not only once main answers
      try {
        const topic = await bridge().invoke('topics.next', { mode, category, skip });
        const others = topicPool(mode, category).filter((t) => t.id !== topic.id);
        const filler = () => (others.length ? pick(others).text : topic.text);
        const reel = [...Array.from({ length: STEPS }, filler), topic.text, filler()];
        const instant = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        setSpin({ topic, reel, frame: instant ? STEPS : 0 });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [mode],
  );

  useEffect(() => void next(settings.category), [next]); // spins once on arrival; later category changes spin through changeCategory
  useEffect(() => {
    if (!spin || spin.frame >= STEPS) return;
    const t = setTimeout(() => setSpin((s) => s && { ...s, frame: s.frame + 1 }), stepMs(spin.frame));
    return () => clearTimeout(t);
  }, [spin]);

  const spinning = !spin || spin.frame < STEPS;
  const length =
    mode === 'deep-research'
      ? `research ${formatClock(settings.researchSecs)}, then speak ${formatClock(settings.speechSecs[mode])}`
      : `speak for ${formatClock(settings.speechSecs[mode])}`;
  const changeCategory = (category: CategoryChoice) => {
    onCategory(category);
    void next(category);
  };
  return (
    <>
      <header className="app-header">
        <button type="button" className="link-btn back" onClick={onBack}>
          ‹ Back to home
        </button>
        <span className="hint">
          {MODES[mode].label} · {length}
        </span>
      </header>
      <main className="screen spin">
        {mode === 'off-the-cuff' && <CategoryPicker value={settings.category} onChange={changeCategory} />}
        <div className="reel">
          <div className="reel-side" aria-hidden="true">
            {spin?.reel[spin.frame - 1] ?? ' '}
          </div>
          <section className="topic-card" aria-label="Your topic" aria-busy={spinning}>
            {spinning ? (
              <>
                <p className="reel-text" aria-hidden="true">
                  {spin?.reel[spin.frame] ?? ' '}
                </p>
                <p className="visually-hidden" role="status">
                  Spinning…
                </p>
              </>
            ) : (
              <>
                <p className="chips">
                  <span className={`chip cat-${spin.topic.category}`}>{categoryLabel(spin.topic.category)}</span>
                  Difficulty: {DIFFICULTY[spin.topic.difficulty]}
                </p>
                <h1>{spin.topic.text}</h1>
              </>
            )}
          </section>
          <div className="reel-side" aria-hidden="true">
            {spin?.reel[spin.frame + 1] ?? ' '}
          </div>
        </div>
        {error && <p role="alert">Couldn’t get a topic: {error}</p>}
        {!spinning && (
          <p className="muted">
            Structure to try: <strong>{FRAMEWORK_CUES[spin.topic.framework].join(' · ')}</strong>
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn btn-large" disabled={spinning} onClick={() => void next(settings.category, spin?.topic.id)}>
            Re-spin
          </button>
          <button type="button" className="btn btn-primary btn-large" disabled={spinning} onClick={() => spin && onStart(spin.topic)}>
            {mode === 'deep-research' ? 'Start research' : 'Start speaking'}
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12h14" />
              <path d="M13 6l6 6-6 6" />
            </svg>
          </button>
        </div>
        {!spinning && (
          <details className="hints">
            <summary>Stuck? Show 3 hints</summary>
            <ul>
              {spin.topic.talkingPoints.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </details>
        )}
      </main>
    </>
  );
}
