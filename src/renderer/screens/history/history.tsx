import { useCallback, useEffect, useState } from 'react';
import type { SessionRow, SessionStatus } from '@shared/bridge-contract/bridge-contract';
import type { Band } from '@core/fillers/fillers';
import { paceBand } from '@core/pace/pace';
import type { ProgressSummary, Trends } from '@core/progress/progress';
import { PACE } from '@core/thresholds/thresholds';
import { MODES, topicTitle } from '@core/topics/topics';
import { bridge } from '../../bridge/bridge';
import { Sparkline } from '../../components/sparkline/sparkline';
import { formatClock } from '../../components/timer-ring/timer-ring';
import { WorkOnNextCard } from '../../components/work-on-next/work-on-next';
import { FOCUS_LABEL, historyDate } from '../../format/format';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type OpenTarget = { screen: 'report'; label: 'Report' } | { screen: 'processing'; label: 'Analyse' };
/** A finished result opens straight in the Report (no pipeline, no sidecar); an abandoned one has nothing to open; anything else is analysed now. */
export const openTarget = (status: SessionStatus): OpenTarget | null =>
  status === 'abandoned'
    ? null
    : status === 'local_ready' || status === 'too_short'
      ? { screen: 'report', label: 'Report' }
      : { screen: 'processing', label: 'Analyse' };

export function HistoryList({
  rows,
  onDelete,
  onOpen,
}: {
  rows: SessionRow[];
  onDelete: (id: string) => void;
  onOpen: (id: string, screen: OpenTarget['screen']) => void;
}) {
  if (!rows.length) return <p className="empty">No speeches yet.</p>;
  return (
    <div className="table-scroll">
      <table className="history-table">
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Topic</th>
            <th scope="col">Mode</th>
            <th scope="col">Length</th>
            <th scope="col" className="num">
              Overall
            </th>
            <th scope="col">Next focus</th>
            <th scope="col">Replay</th>
            <th scope="col">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const target = openTarget(r.status);
            return (
              <tr key={r.id}>
                <td>{historyDate(r.createdAt)}</td>
                <td>
                  {topicTitle(r.topicId)}
                  {r.attempt > 1 && <span className="muted"> (attempt {r.attempt})</span>}
                  {r.status === 'too_short' && <span className="row-flag">Too short to analyse</span>}
                  {r.status === 'abandoned' && <span className="row-flag">Not recorded · notes kept</span>}
                </td>
                <td>{MODES[r.mode].label}</td>
                <td>{target ? (r.durationMs === null ? 'Length unknown' : formatClock(Math.floor(r.durationMs / 1000))) : '–'}</td>
                <td className="num">
                  {r.overall === null ? (
                    <>
                      <span aria-hidden="true">—</span>
                      <span className="visually-hidden">No score</span>
                    </>
                  ) : (
                    <strong>{r.overall.toFixed(1)}</strong>
                  )}
                </td>
                <td>{r.nextFocus && FOCUS_LABEL[r.nextFocus]}</td>
                <td>{target && <audio controls preload="none" src={`media://session/${r.id}/recording.webm`} aria-label="Replay" />}</td>
                <td>
                  {target && (
                    <>
                      <button type="button" className="link-btn" onClick={() => onOpen(r.id, target.screen)}>
                        {target.label}
                      </button>
                    </>
                  )}
                  <button type="button" className="link-btn danger" onClick={() => onDelete(r.id)}>
                    Delete
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const PACE_NOTE: Record<Band, string> = { good: 'in the good band', ok: 'just outside the good band', flag: 'well outside the good band' };
export const speeches = (n: number, what = 'speech') => `${n} ${what}${n === 1 ? '' : 'es'}`;

/** How the latest value moved since the window's first ("down from 6.4"), or null when it reads the same. */
export function change(values: number[], format: (v: number) => string): { direction: 'up' | 'down'; text: string } | null {
  const [first, last] = [values[0], values.at(-1)];
  if (last === undefined || format(first) === format(last)) return null;
  const direction = last < first ? 'down' : 'up';
  return { direction, text: `${direction} from ${format(first)}` };
}

/** One trend card: the latest value, how it moved since the window's first, and the sparkline with its numbers as text. */
function TrendCard({ id, title, values, format, note, better, band, over, unit }: {
  id: string;
  title: string;
  /** Oldest first. */
  values: number[];
  format: (v: number) => string;
  /** Said instead of the change (pace's band, eye contact's camera count). */
  note?: string;
  /** Which way is better, to colour the change. */
  better?: 'up' | 'down';
  band?: readonly number[];
  over: string;
  /** After the value, muted ("/ 10"). */
  unit?: string;
}) {
  const last = values.at(-1);
  const moved = change(values, format);
  return (
    <section className="trend" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <div className="trend-value">
        <span>{last === undefined ? '–' : format(last)}</span>
        {unit && last !== undefined && <span className="muted">{unit}</span>}
        {(note ?? moved) && <span className={!note && moved?.direction === better ? 'trend-note good' : 'trend-note'}>{note ?? moved?.text}</span>}
      </div>
      {values.length > 1 && <Sparkline values={values} band={band} label={`${title} over ${over}: ${values.map(format).join(', ')}`} />}
    </section>
  );
}

const SCORE_TITLES = { delivery: 'Delivery', voice: 'Voice', vocabulary: 'Vocabulary', content: 'Content', focus: 'Focus', structure: 'Structure' } as const;

/** The scores out of 10 over the same window: the overall large, then one small trend per score. */
export function ScoreTrends({ trends }: { trends: Trends }) {
  const over = `the last ${speeches(trends.sessions)}`;
  const { overall } = trends.scores;
  const last = overall.at(-1);
  const moved = change(overall, (v) => v.toFixed(1));
  const scores = (Object.keys(SCORE_TITLES) as (keyof typeof SCORE_TITLES)[]).filter((k) => trends.scores[k].length);
  return (
    <>
      {last !== undefined && (
        <section className="overall-trend" aria-labelledby="trend-overall">
          <div className="overall">
            <h2 id="trend-overall">Overall</h2>
            <p className="overall-value">
              <span>{last.toFixed(1)}</span>
              <span className="muted">/ 10</span>
            </p>
            {moved && <span className={moved.direction === 'up' ? 'trend-note good' : 'trend-note'}>{moved.text}</span>}
          </div>
          {overall.length > 1 && <Sparkline values={overall} label={`Overall score over ${over}: ${overall.map((v) => v.toFixed(1)).join(', ')}`} />}
        </section>
      )}
      {scores.length > 0 && (
        <section className="by-score" aria-labelledby="by-score">
          <h2 id="by-score">By score</h2>
          <div className="trends">
            {scores.map((k) => (
              <TrendCard key={k} id={`trend-${k}`} title={SCORE_TITLES[k]} values={trends.scores[k]} format={String} unit="/ 10" better="up" over={over} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/** History's progress: the last 14 analysed speeches, oldest to newest. */
export function TrendCards({ trends }: { trends: Trends }) {
  const over = `the last ${speeches(trends.sessions)}`;
  const camera = trends.eyeContactPct.length;
  const latestPace = trends.wpm.at(-1);
  return (
    <div className="trends">
      <TrendCard id="trend-fillers" title="Fillers per minute" values={trends.fillersPerMin} format={(v) => v.toFixed(1)} better="down" over={over} />
      <TrendCard
        id="trend-pace"
        title="Pace (wpm)"
        values={trends.wpm}
        format={(v) => String(Math.round(v))}
        note={latestPace === undefined ? undefined : PACE_NOTE[paceBand(latestPace)]}
        band={PACE.good}
        over={over}
      />
      <TrendCard id="trend-pitch" title="Pitch variation (st)" values={trends.pitchSdSt} format={(v) => v.toFixed(1)} better="up" over={over} />
      <TrendCard
        id="trend-eye"
        title="Eye contact"
        values={trends.eyeContactPct}
        format={(v) => `${Math.round(v)}%`}
        note={camera ? speeches(camera, 'camera speech') : 'No camera speeches yet'}
        over={speeches(camera, 'camera speech')}
      />
    </div>
  );
}

// shortcut: shows the newest 100 with no paging; add "Load more" with session.list `before` when History gets long.
export function History({
  progress,
  onChange,
  onPractise,
  onOpen,
}: {
  progress?: ProgressSummary;
  /** A session was deleted: the progress above is out of date. */
  onChange: () => void;
  onPractise: () => void;
  onOpen: (sessionId: string, screen: OpenTarget['screen']) => void;
}) {
  const [rows, setRows] = useState<SessionRow[]>();
  const [error, setError] = useState<string>();
  const load = useCallback(
    () =>
      bridge()
        .invoke('session.list', { limit: 100 })
        .then(setRows, (e: unknown) => setError(message(e))),
    [],
  );
  useEffect(() => void load(), [load]);
  const remove = (sessionId: string) => {
    if (!confirm('Delete this speech and its recording? This cannot be undone.')) return;
    bridge()
      .invoke('session.delete', { sessionId })
      .then(() => {
        onChange();
        return load();
      })
      .catch((e: unknown) => setError(message(e)));
  };
  return (
    <main className="screen history">
      <div className="title-row">
        <h1>Your progress</h1>
        {!!progress?.trends.sessions && <span className="muted">Last {speeches(progress.trends.sessions)}</span>}
      </div>
      {error && <p role="alert">{error}</p>}
      {progress &&
        (progress.trends.sessions ? (
          <>
            <ScoreTrends trends={progress.trends} />
            <section className="measurements" aria-labelledby="measurements">
              <h2 id="measurements">Measurements</h2>
              <TrendCards trends={progress.trends} />
            </section>
          </>
        ) : (
          <p className="muted">Trends start with your first analysed speech.</p>
        ))}
      {progress?.workOnNext && <WorkOnNextCard work={progress.workOnNext} onPractise={onPractise} primary />}
      <section className="all-speeches" aria-labelledby="all-speeches">
        <h2 id="all-speeches">All speeches</h2>
        {rows ? (
          <HistoryList rows={rows} onDelete={remove} onOpen={onOpen} />
        ) : (
          <p className="empty" role="status">
            Loading…
          </p>
        )}
      </section>
    </main>
  );
}
