import type { Mode, Settings } from '@shared/bridge-contract/bridge-contract';
import type { ProgressSummary } from '@core/progress/progress';
import { MODES, RESEARCH } from '@core/topics/topics';
import { formatClock } from '../../components/timer-ring/timer-ring';
import { WorkOnNextCard } from '../../components/work-on-next/work-on-next';
import { change, speeches } from '../history/history';
import { CategoryPicker } from '../topic-spin/topic-spin';

/** − value + in whole minutes. */
function Stepper({ label, secs, range, onChange }: { label: string; secs: number; range: { minSecs: number; maxSecs: number }; onChange: (secs: number) => void }) {
  return (
    <div className="setting">
      <span>{label}</span>
      <div className="stepper">
        <button type="button" aria-label={`Less ${label.toLowerCase()}`} disabled={secs <= range.minSecs} onClick={() => onChange(secs - 60)}>
          −
        </button>
        <output aria-live="polite" aria-label={label}>
          {formatClock(secs)}
        </output>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={secs >= range.maxSecs} onClick={() => onChange(secs + 60)}>
          +
        </button>
      </div>
    </div>
  );
}

const Arrow = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14" />
    <path d="M13 6l6 6-6 6" />
  </svg>
);

export function Home({
  settings,
  progress,
  onChange,
  onSpin,
}: {
  settings: Settings;
  progress?: ProgressSummary;
  onChange: (settings: Settings) => void;
  onSpin: (mode: Mode) => void;
}) {
  const speech = (mode: Mode) => (
    <Stepper
      label="Speech length"
      secs={settings.speechSecs[mode]}
      range={MODES[mode].speechPolicy}
      onChange={(secs) => onChange({ ...settings, speechSecs: { ...settings.speechSecs, [mode]: secs } })}
    />
  );
  const trends = progress?.trends;
  // The overall once there is one (a coached speech), else fillers: "Last 5 speeches · overall 7.4, up from 6.1".
  const [what, values, format, unit] = trends?.scores.overall.length
    ? ['overall', trends.scores.overall, (v: number) => v.toFixed(1), '']
    : ['fillers', trends?.fillersPerMin ?? [], (v: number) => v.toFixed(1), ' / min'];
  const moved = change(values, format);
  return (
    <main className="screen home">
      <div className="page-title">
        <h1>Ready to speak?</h1>
        <p className="intro">Spin a topic, talk for a minute, and get coached on your own words.</p>
        {trends && values.length > 0 && (
          <p className="hint">
            Last {speeches(trends.sessions)} · {what} {format(values.at(-1)!)}
            {unit}
            {moved && `, ${moved.text}`}
          </p>
        )}
      </div>
      <div className="practice">
        <CategoryPicker value={settings.category} onChange={(category) => onChange({ ...settings, category })} />
        <div className="modes">
          <section className="card mode" aria-labelledby="mode-off-the-cuff">
            <div className="mode-head">
              <h2 id="mode-off-the-cuff">Off the cuff</h2>
              <p className="muted">Spin and speak. No prep.</p>
            </div>
            <div className="settings">{speech('off-the-cuff')}</div>
            <button type="button" className="btn btn-primary btn-large" onClick={() => onSpin('off-the-cuff')}>
              Spin a topic
              <Arrow />
            </button>
          </section>
          <section className="card mode" aria-labelledby="mode-deep-research">
            <div className="mode-head">
              <h2 id="mode-deep-research">Deep research</h2>
              <p className="muted">Learn a concept, then explain it.</p>
            </div>
            <div className="settings">
              <Stepper
                label="Research time"
                secs={settings.researchSecs}
                range={RESEARCH}
                onChange={(researchSecs) => onChange({ ...settings, researchSecs })}
              />
              {speech('deep-research')}
            </div>
            <button type="button" className="btn btn-large" onClick={() => onSpin('deep-research')}>
              Spin a topic
              <Arrow />
            </button>
          </section>
        </div>
      </div>
      {/* Practise now simply spins Off the cuff: the focus is about how they speak, whatever the topic. */}
      {progress?.workOnNext && <WorkOnNextCard work={progress.workOnNext} onPractise={() => onSpin('off-the-cuff')} />}
    </main>
  );
}
