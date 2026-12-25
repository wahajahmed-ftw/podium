import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { CoachResult, Metrics, SessionBundle, SessionRow, Word } from '@shared/bridge-contract/bridge-contract';
import { contextFillerCandidates, type CoachFeedback } from '@core/coaching/coaching';
import type { ExpressivenessBand, FaceMetrics, Framing, HeadMovementBand } from '@core/face-metrics/face-metrics';
import type { Band } from '@core/fillers/fillers';
import type { Evidence } from '@core/local-report/local-report';
import type { PitchBand } from '@core/pitch/pitch';
import { compareAttempts, headline } from '@core/progress/progress';
import { CLAUDE_SCORES, hesitations, scoresFor, type Scores } from '@core/scores/scores';
import { FACE, FILLER_BAND_EDGES, PACE, PITCH, THRESHOLDS_VERSION } from '@core/thresholds/thresholds';
import { MODES, topicTitle } from '@core/topics/topics';
import { bridge } from '../../bridge/bridge';
import { CoachBar } from '../../components/coach-bar/coach-bar';
import { MetricChip } from '../../components/metric-chip/metric-chip';
import { Sparkline } from '../../components/sparkline/sparkline';
import { formatClock } from '../../components/timer-ring/timer-ring';
import { TranscriptView } from '../../components/transcript-view/transcript-view';
import { reportDate } from '../../format/format';

const FILLER_EDGES = `good < ${FILLER_BAND_EDGES.good}, ok ${FILLER_BAND_EDGES.good}–${FILLER_BAND_EDGES.flag}, flag > ${FILLER_BAND_EDGES.flag} per minute`;
const [GOOD, OK] = [PACE.good, PACE.ok];
const PACE_EDGES = `good ${GOOD[0]}–${GOOD[1]}, ok ${OK[0]}–${GOOD[0]} or ${GOOD[1]}–${OK[1]}, flag < ${OK[0]} or > ${OK[1]} wpm`;
const PITCH_EDGES = `flat < ${PITCH.flatBelowSt.toFixed(1)}, varied ${PITCH.flatBelowSt.toFixed(1)}–${PITCH.veryVariedAboveSt.toFixed(1)}, very varied > ${PITCH.veryVariedAboveSt.toFixed(1)} semitones (a guess until calibrated)`;
const PITCH_TONE: Record<PitchBand, Band> = { flat: 'flag', varied: 'good', 'very-varied': 'good' };
const CONTACT_EDGES = `Facing the camera (head and eyes toward the lens) over speaking time: good ≥ ${FACE.contactGoodPct}%, ok ${FACE.contactOkPct}–${FACE.contactGoodPct}%, flag < ${FACE.contactOkPct}%`;
const MOVEMENT_EDGES = `How much your head turned and nodded (SD): very still < ${FACE.stillBelowDeg}°, natural ${FACE.stillBelowDeg}–${FACE.busyAboveDeg}°, lots of movement > ${FACE.busyAboveDeg}°`;
const MOVEMENT: Record<HeadMovementBand, [Band, string]> = { 'very-still': ['ok', 'very still'], natural: ['good', 'natural'], lots: ['ok', 'lots of movement'] };
const FRAMING: Record<Framing, string> = {
  centred: 'centred',
  left: 'drifted to your left',
  right: 'drifted to your right',
  low: 'lower than at calibration',
  high: 'higher than at calibration',
  'too-close': 'closer than at calibration',
  'too-far': 'further back than at calibration',
};
const EXPRESSIVENESS: Record<ExpressivenessBand, string> = { low: 'your brows and smile barely moved', natural: 'natural', high: 'very animated' };
const clock = (ms: number) => formatClock(Math.floor(ms / 1000));
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const times = (n: number) => (n === 1 ? 'once' : `${n} times`);

const FIX_COUNT = ['', 'One thing', 'Two things', 'Three things'];

/** How each metric reads in the attempt line: "overall 6.1 → 6.7", "fillers 5.0 → 3.1 per min". */
const COMPARED: Record<ReturnType<typeof compareAttempts>[number]['metric'], [string, (v: number) => string, string]> = {
  overall: ['overall', (v) => v.toFixed(1), ''],
  fillersPerMin: ['fillers', (v) => v.toFixed(1), ' per min'],
  wpm: ['pace', (v) => String(Math.round(v)), ' wpm'],
  pitchSdSt: ['pitch variation', (v) => v.toFixed(1), ' st'],
  eyeContactPct: ['eye contact', (v) => `${Math.round(v)}%`, ''],
};

/** A speech's scores as its report shows them: Claude's part only from coach-v2 feedback that is not being replaced. */
const reportScores = (b: Pick<SessionBundle, 'metrics' | 'coach' | 'coaching'>, metrics: Metrics) =>
  scoresFor(metrics, b.coaching ? null : b.coach?.feedback?.ratings);

/** Attempt N vs the one it retried: the overall when both have one, else the metrics; both must have metrics. */
function AttemptLine({ attempt, previous, metrics, scores }: { attempt: number; previous: SessionBundle & { metrics: Metrics }; metrics: Metrics; scores: Scores }) {
  const rows = compareAttempts({ ...headline(previous.metrics), overall: reportScores(previous, previous.metrics).overall }, { ...headline(metrics), overall: scores.overall });
  if (!rows.length) return null;
  return (
    <div className="attempt-compare">
      Attempt {attempt} vs {previous.session.attempt}:
      <ul>
        {rows.map(({ metric, before, after }) => {
          const [name, format, unit] = COMPARED[metric];
          return (
            <li key={metric}>
              {name}{' '}
              <strong>
                {format(before)} → {format(after)}
              </strong>
              {unit}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Exactly the words an evidence range names, fillers marked, with a replay from the first one's start. */
function Quote({ evidence, words, fillerIds, onSeek }: { evidence: Evidence; words: Word[]; fillerIds: ReadonlySet<number>; onSeek: (ms: number) => void }) {
  const quoted = words.filter((w) => w.id >= evidence.startWordId && w.id <= evidence.endWordId);
  if (!quoted.length) return null;
  const at = clock(quoted[0].startMs);
  return (
    <blockquote className="quote-row">
      <span>
        “
        {quoted.map((w, i) => (
          <Fragment key={w.id}>
            {i > 0 && ' '}
            {fillerIds.has(w.id) ? <mark>{w.text}</mark> : w.text}
          </Fragment>
        ))}
        ”
      </span>
      <button type="button" className="play" aria-label={`Play from ${at}`} onClick={() => onSeek(quoted[0].startMs)}>
        <PlayIcon />
        {at}
      </button>
    </blockquote>
  );
}

interface Point {
  title: string;
  detail: string;
  evidence: Evidence[];
}

const LOCAL = <span className="tag">From the app’s measurements</span>;

/** What worked, then up to three fixes, each quoting their words; `local` tags the app's own. */
function Feedback({
  strength,
  fixes,
  quote,
  local,
}: {
  strength: Point | null;
  fixes: (Point & { tryThis: string })[];
  quote: (e: Evidence, i: number) => ReactNode;
  local: { strength: boolean; fixes: boolean };
}) {
  return (
    <>
      {strength && (
        <section className="strength" aria-labelledby="strength">
          <div className="section-head">
            <h2 id="strength">What worked</h2>
            {local.strength && LOCAL}
          </div>
          <p className="lead">
            {strength.title}. {strength.detail}
          </p>
          {strength.evidence.map(quote)}
        </section>
      )}
      {fixes.length > 0 && (
        <section className="fixes" aria-labelledby="fixes">
          <div className="section-head">
            <h2 id="fixes">{FIX_COUNT[fixes.length]} to fix</h2>
            {local.fixes && LOCAL}
          </div>
          {fixes.map((f, i) => (
            <article key={i} className="fix">
              <h3>
                {i + 1}. {f.title}
              </h3>
              {f.detail && <p>{f.detail}</p>}
              {f.evidence.map(quote)}
              <p>
                <strong>Try:</strong> {f.tryThis}
              </p>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

/** Why Claude's part is missing, said above the scorecard, with the one way to ask again. */
const NOT_COACHED: Record<Exclude<CoachResult['outcome'], 'ok'>, string> = {
  limit: 'Claude couldn’t coach this one: usage limit reached.',
  auth: 'Claude isn’t signed in, so it couldn’t coach this one.',
  error: 'Claude couldn’t coach this one.',
};
function CoachStatus({ coach, onCoach }: { coach: CoachResult | null; onCoach: () => void }) {
  return (
    <section className="coach-status" role="status" aria-label="Coaching status">
      <p>
        {!coach ? 'Coaching has not run for this speech.' : coach.outcome === 'ok' ? 'Coached before scores out of 10.' : NOT_COACHED[coach.outcome]}{' '}
        {coach?.outcome !== 'ok' && coach?.message && <span className="muted">{coach.message}</span>}
        {coach?.outcome !== 'ok' && coach?.feedback && <span className="muted"> The coaching below is from the last run that worked.</span>}
      </p>
      <button type="button" className="btn" onClick={onCoach}>
        {coach ? 'Re-run coaching' : 'Run coaching'}
      </button>
    </section>
  );
}

/** Claude's word upgrades and rewrite, shown once its coaching succeeded. */
function Coaching({ feedback, claudeInput }: { feedback: CoachFeedback; claudeInput: string | null }) {
  return (
    <section className="coaching" aria-labelledby="words">
      <div className="section-head">
        <h2 id="words">Sharper words</h2>
        <span className="tag">Coaching by Claude</span>
      </div>
      {feedback.vocabulary.length > 0 && (
        <ul className="upgrades">
          {feedback.vocabulary.map((v, i) => (
            <li key={i}>
              <s>{v.original}</s>
              <ArrowIcon />
              {v.better.map((b, j) => (
                <Fragment key={j}>
                  {j > 0 && <span className="muted">or</span>}
                  <strong>{b}</strong>
                </Fragment>
              ))}
            </li>
          ))}
        </ul>
      )}
      {feedback.rewrite && (
        <div className="rewrite">
          <span className="rewrite-title">Rewrite</span>
          <s>“{feedback.rewrite.original}”</s>
          <strong>“{feedback.rewrite.rewritten}”</strong>
        </div>
      )}
      {!feedback.vocabulary.length && !feedback.rewrite && <p className="muted">No word changes this time.</p>}
      {claudeInput && (
        <details>
          <summary>See exactly what was sent to Claude</summary>
          <pre className="sent">{claudeInput}</pre>
        </details>
      )}
    </section>
  );
}

const NAMES: Record<keyof Omit<Scores, 'scoringVersion' | 'overall'>, string> = {
  delivery: 'Delivery',
  voice: 'Voice',
  eyeContact: 'Eye contact',
  vocabulary: 'Vocabulary',
  content: 'Content',
  focus: 'Focus',
  structure: 'Structure',
};
const COUNT_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];

/** The one-line reason under each calculated score, from the same metrics it was scored on. */
function measuredWhy(m: Metrics): Partial<Record<keyof typeof NAMES, string>> {
  const n = hesitations(m);
  const pace = m.pace.band === 'good' ? 'in range' : m.pace.wpm > PACE.good[1] ? 'fast' : 'slow';
  const flat = m.pitch?.flatStretches ?? [];
  const lookedAway = m.face?.lookAways.filter((l) => !l.duringPause).length ?? 0;
  return {
    delivery: `Pace ${Math.round(m.pace.wpm)} wpm, ${pace}; fillers ${m.fillers.perMin.toFixed(1)} / min${n === undefined ? '' : `; ${count(n, 'mid-sentence stall')}`}.`,
    ...(m.pitch && {
      voice: `Pitch ${m.pitch.band.replace('-', ' ')} ${m.pitch.sdSt.toFixed(1)} st${flat.length === 1 ? `; one flat stretch at ${clock(flat[0].startMs)}–${clock(flat[0].endMs)}` : flat.length ? `; ${flat.length} flat stretches` : ''}.`,
    }),
    ...(m.face && { eyeContact: `Facing the camera ${m.face.eyeContactPct}% of the time${lookedAway ? `; looked away ${times(lookedAway)} mid-sentence` : ''}.` }),
  };
}

/** The scorecard (approved boards 8b–8d): overall out of 10, then each score with its reason; Claude's wait shows in place of the overall. */
function Scorecard({ scores, metrics, feedback, coaching, typicalMs }: { scores: Scores; metrics: Metrics; feedback: CoachFeedback | null; coaching: boolean; typicalMs: number }) {
  const why = { ...measuredWhy(metrics), ...(feedback?.ratings && Object.fromEntries(CLAUDE_SCORES.map((k) => [k, feedback.ratings[k].why]))) };
  const rows = (Object.keys(NAMES) as (keyof typeof NAMES)[]).filter((k) => scores[k] !== undefined);
  const missing = CLAUDE_SCORES.filter((k) => scores[k] === undefined).map((k) => NAMES[k]);
  return (
    <section className="scorecard" aria-labelledby="scorecard">
      <h2 id="scorecard" className="visually-hidden">
        Scorecard
      </h2>
      <div className="overall">
        <span className="muted">Overall</span>
        {coaching ? (
          <CoachBar typicalMs={typicalMs} title="Claude is reviewing your speech…" />
        ) : (
          <>
            <p className="overall-value">
              {scores.overall === undefined ? (
                <span className="none" aria-label="No overall score">
                  —
                </span>
              ) : (
                <span>{scores.overall.toFixed(1)}</span>
              )}
              <span className="muted">/ 10</span>
            </p>
            <span className="hint small">{scores.overall === undefined ? 'Needs Claude' : `Weighted across all ${COUNT_WORDS[rows.length]} scores`}</span>
          </>
        )}
      </div>
      <ul aria-label="Scores out of 10" className="score-rows">
        {rows.map((k) => (
          <li key={k}>
            <span className="name">
              {NAMES[k]}
              {k === 'eyeContact' && <span className="muted"> (camera on)</span>}
            </span>
            <span className="score">
              <strong>{scores[k]}</strong>
              <span className="muted"> / 10</span>
            </span>
            <span className="score-bar" aria-hidden="true">
              <span style={{ width: `${scores[k]! * 10}%` }} />
            </span>
            <span className="why">{why[k]}</span>
            <span className="by">{(CLAUDE_SCORES as readonly string[]).includes(k) ? 'Claude' : 'measured'}</span>
          </li>
        ))}
        {!coaching && missing.length > 0 && <li className="need">Overall, {missing.join(', ')} need Claude</li>}
      </ul>
    </section>
  );
}

/** "+2 context fillers ("like", "you know") confirmed by Claude": never added to the um/uh count. */
function contextFillerLine(words: Word[], feedback: CoachFeedback | null): string | null {
  const ids = new Set(feedback?.contextFillerIds);
  if (!ids.size) return null;
  const phrases = [...new Set(contextFillerCandidates(words).flatMap((c) => (ids.has(c.id) ? [`“${c.phrase}”`] : [])))];
  return `+${ids.size} context filler${ids.size === 1 ? '' : 's'} (${phrases.join(', ')}) confirmed by Claude, counted separately.`;
}

/** The camera's line in the report: facing the camera over the whole recording, look-aways shaded, then framing and the rest. */
function FacingStrip({ face, durationMs }: { face: FaceMetrics; durationMs: number }) {
  const segments: { flex: number; away: boolean }[] = [];
  let at = 0;
  for (const l of face.lookAways) {
    segments.push({ flex: Math.max(0, l.startMs - at), away: false }, { flex: l.endMs - Math.max(at, l.startMs), away: true });
    at = l.endMs;
  }
  segments.push({ flex: Math.max(0, durationMs - at), away: false });
  const when = face.lookAways.map((l) => `${clock(l.startMs)} ${l.duringPause ? 'during a pause, which is fine' : 'mid-sentence'}`);
  const extras = [
    face.framing && `Framing: ${FRAMING[face.framing]}`,
    face.expressiveness && `Expressiveness: ${EXPRESSIVENESS[face.expressiveness.band]}`,
    face.smiles.length > 0 && count(face.smiles.length, 'smile'),
    face.headTilts.length > 0 && `head tilted ${times(face.headTilts.length)}`,
    face.faceLost.length > 0 && `out of view ${times(face.faceLost.length)}`,
  ].filter(Boolean);
  return (
    <div className="figure">
      <span className="figure-title">Facing the camera</span>
      <div
        className="facing-strip"
        role="img"
        aria-label={`Facing the camera ${face.eyeContactPct}% of speaking time${when.length ? `; looked away at ${when.join(', ')}` : ''}`}
      >
        {segments.map((s, i) => s.flex > 0 && <span key={i} className={s.away ? 'away' : undefined} style={{ flex: s.flex }} />)}
      </div>
      <span className="caption">{when.length ? `Orange = looked away (${when.join('; ')})` : 'You faced the camera throughout.'}</span>
      {extras.length > 0 && <span className="caption">{extras.join(' · ')}</span>}
      {!face.calibrated && <span className="caption">Not calibrated: measured against looking straight ahead.</span>}
    </div>
  );
}

function Numbers({ metrics, onSeek, flatInFixes, extra }: { metrics: Metrics; onSeek: (ms: number) => void; flatInFixes: boolean; extra: string | null }) {
  const { fillers, pace, pauses, pitch, face, unavailable } = metrics;
  const kinds = (kind: string) => pauses?.pauses.filter((p) => p.kind === kind).length ?? 0;
  const paceSeries = pace.series.map(Math.round);
  return (
    <section aria-labelledby="numbers">
      <h2 id="numbers">The numbers</h2>
      <div className="metric-grid">
        <MetricChip label="Pace" value={`${Math.round(pace.wpm)} wpm`} tone={pace.band} band={pace.band} edges={PACE_EDGES} />
        <MetricChip
          label="Fillers"
          value={`${fillers.perMin.toFixed(1)}/min`}
          tone={fillers.band}
          band={fillers.band}
          edges={FILLER_EDGES}
          detail={`${fillers.count} um/uh and repeated words in ${Math.round(metrics.durationMs / 1000)} s`}
        />
        {pauses ? (
          <MetricChip
            label="Long pauses"
            value={pauses.longCount}
            edges="Silent gaps of 2 s or more; beats and hesitations are 1–2 s"
            detail={
              <>
                {/* reads as one line to a screen reader: "Long pauses 1 · 2 deliberate beats · 0 hesitations" */}
                <span className="visually-hidden">· </span>
                {count(kinds('beat'), 'deliberate beat')} · {count(kinds('hesitation'), 'hesitation')}
              </>
            }
          />
        ) : (
          <MetricChip label="Long pauses" value="unavailable" detail={unavailable.pauses} />
        )}
        {pitch ? (
          <MetricChip label="Pitch variation" value={`${pitch.sdSt.toFixed(1)} st`} tone={PITCH_TONE[pitch.band]} band={pitch.band.replace('-', ' ')} edges={PITCH_EDGES} />
        ) : (
          <MetricChip label="Pitch variation" value="unavailable" detail={unavailable.pitch} />
        )}
        {face && (
          <>
            <MetricChip label="Eye contact" value={`${face.eyeContactPct}%`} tone={face.eyeContactBand} band={face.eyeContactBand} edges={CONTACT_EDGES} />
            {face.headMovement && (
              <MetricChip
                label="Head movement"
                value={`${Math.round(face.headMovement.sdDeg)}°`}
                tone={MOVEMENT[face.headMovement.band][0]}
                band={MOVEMENT[face.headMovement.band][1]}
                edges={MOVEMENT_EDGES}
              />
            )}
          </>
        )}
        {unavailable.face && <MetricChip label="Eye contact" value="unavailable" detail={unavailable.face} />}
      </div>
      {extra && <p className="hint small">{extra}</p>}
      {pace.slowStart && pace.firstWordMs !== null && <p className="hint">Slow start: first word at {clock(pace.firstWordMs)}</p>}
      <div className="figure">
        <span className="figure-title">Pace over time</span>
        <Sparkline values={paceSeries} band={PACE.good} label={`Pace every 15 s: ${paceSeries.join(', ')} wpm`} />
        <span className="caption">
          Shaded band = {GOOD[0]}–{GOOD[1]} wpm
        </span>
      </div>
      {face && <FacingStrip face={face} durationMs={metrics.durationMs} />}
      {pitch && pitch.flatStretches.length > 0 && !flatInFixes && (
        <div className="figure">
          <span className="figure-title">Flat voice</span>
          {pitch.flatStretches.map((s) => (
            <p key={s.startMs} className="quote-row">
              Pitch barely moved {clock(s.startMs)}–{clock(s.endMs)}
              <button type="button" className="play" aria-label={`Listen from ${clock(s.startMs)}`} onClick={() => onSeek(s.startMs)}>
                <PlayIcon />
                {clock(s.startMs)}
              </button>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

const ArrowIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-label="becomes" role="img">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

const PlayIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

/**
 * The report body for one analysed speech; `onSeek` replays from a time in ms, `onReanalyse` re-runs an out-of-date one,
 * `onCoach` asks Claude again. Claude's strength, fixes and next focus replace the local ones when they passed validation;
 * a dropped strength or every fix dropped falls back to the local report's. While Claude is coaching, its parts are shown
 * as pending, never as the local report's template text that would then be swapped out.
 */
export function ReportView({
  bundle,
  previous,
  onSeek,
  onReanalyse,
  onCoach,
  onRetry,
}: {
  bundle: SessionBundle;
  /** The attempt this one retried, when it is still there. */
  previous?: SessionBundle | null;
  onSeek: (ms: number) => void;
  onReanalyse: () => void;
  onCoach: () => void;
  onRetry?: () => void;
}) {
  const { session, transcript, metrics, localReport: report, coach, coaching, claudeInput } = bundle;
  if (session.status === 'too_short')
    return (
      <div className="card">
        <p role="status">Too short to analyse. Speak for at least 15 seconds to get a report.</p>
        {onRetry && (
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            Retry this topic
          </button>
        )}
      </div>
    );
  if (!transcript || !metrics)
    return (
      <p className="card" role="status">
        This speech has not been analysed yet.
      </p>
    );
  // Made with other thresholds, or before the local report existed: offer the update rather than old numbers.
  const current = metrics.thresholdsVersion === THRESHOLDS_VERSION && report !== null;
  const fillerIds = new Set(metrics.fillers.hits.map((h) => h.wordId));
  const quote = (e: Evidence, i: number) => <Quote key={i} evidence={e} words={transcript} fillerIds={fillerIds} onSeek={onSeek} />;
  // A failed run keeps the last good coaching, shown under the failure notice.
  const claude = coaching ? null : (coach?.feedback ?? null);
  const fixes = claude?.fixes.length ? claude.fixes : (report?.fixes ?? []);
  const nextFocus = claude?.nextFocus ?? report?.nextFocus;
  // No words heard: nothing was measured or coached, so no scorecard either.
  const scored = current && transcript.length > 0;
  const scores = reportScores(bundle, metrics);
  const pending = scored && coaching;
  const retry = onRetry && (
    <button type="button" className={pending ? 'btn' : 'btn btn-primary'} onClick={onRetry}>
      Retry this topic
    </button>
  );
  return (
    <>
      {scored && !coaching && (coach?.outcome !== 'ok' || !claude?.ratings) && <CoachStatus coach={coach} onCoach={onCoach} />}
      {scored && <Scorecard scores={scores} metrics={metrics} feedback={claude} coaching={coaching} typicalMs={bundle.coachTypicalMs} />}
      <div className="report-layout">
        <div className="report-main">
          {current && !pending && (
            <Feedback
              strength={claude?.strength ?? report.strength}
              fixes={fixes}
              quote={quote}
              local={{ strength: !claude?.strength, fixes: !claude?.fixes.length }}
            />
          )}
          {scored && claude && <Coaching feedback={claude} claudeInput={coach?.outcome === 'ok' ? claudeInput : null} />}
          {!current && (
            <div role="status">
              <p>This report was made with older scoring rules.</p>
              <button type="button" className="btn btn-primary" onClick={onReanalyse}>
                Update report
              </button>
            </div>
          )}
          <section aria-labelledby="transcript">
            <div className="section-head">
              <h2 id="transcript">Transcript</h2>
              <span className="hint">Click any word to play from there</span>
            </div>
            <TranscriptView
              words={transcript}
              fillerIds={fillerIds}
              pauses={current ? metrics.pauses?.pauses : undefined}
              onSeek={onSeek}
            />
            <div className="legend">
              <span>
                <mark>um</mark> filler
              </span>
              {current && metrics.pauses && (
                <>
                  <span>
                    <span className="pause-mark hesitation">pause</span> hesitation mid-sentence
                  </span>
                  <span>
                    <span className="pause-mark beat">beat</span> good pause at a sentence end
                  </span>
                  <span>
                    <span className="pause-mark">long pause</span> 2 s or more at a sentence end
                  </span>
                </>
              )}
            </div>
          </section>
        </div>
        {current && (
          <aside className="report-aside">
            {pending && retry}
            {!pending && (nextFocus || onRetry) && (
              <section className="card next-focus" aria-labelledby="next-focus">
                <h2 id="next-focus">Next focus</h2>
                {nextFocus && <p className="lead">{nextFocus.drill}</p>}
                {/* No speech heard on either side measures zeros, which would read as a big change: no comparison then. */}
                {previous?.metrics && !!previous.transcript?.length && transcript.length > 0 && (
                  <AttemptLine attempt={session.attempt} previous={{ ...previous, metrics: previous.metrics }} metrics={metrics} scores={scores} />
                )}
                {retry}
              </section>
            )}
            <Numbers metrics={metrics} onSeek={onSeek} flatInFixes={fixes.some((f) => f.key === 'monotone')} extra={contextFillerLine(transcript, claude)} />
          </aside>
        )}
      </div>
    </>
  );
}

export function Report({ sessionId, onReanalyse, onRetry }: { sessionId: string; onReanalyse: () => void; onRetry: (session: SessionRow) => void }) {
  const [bundle, setBundle] = useState<SessionBundle>();
  const [previous, setPrevious] = useState<SessionBundle | null>(null);
  const [error, setError] = useState<string>();
  const audio = useRef<HTMLAudioElement>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const load = useCallback(() => void bridge().invoke('session.get', { sessionId }).then(setBundle, fail), [sessionId]);
  useEffect(() => {
    load();
    // Coaching fills in when it arrives.
    return bridge().on('coach.done', (e) => e.sessionId === sessionId && load());
  }, [sessionId, load]);
  const retryOf = bundle?.session.retryOf;
  useEffect(() => {
    setPrevious(null);
    if (!retryOf) return;
    // A deleted earlier attempt simply has no comparison.
    bridge()
      .invoke('session.get', { sessionId: retryOf })
      .then(setPrevious)
      .catch(() => {});
  }, [retryOf]);
  const coach = () => void bridge().invoke('coach.run', { sessionId }).then(load, fail);
  const seek = (ms: number) => {
    if (!audio.current) return;
    audio.current.currentTime = ms / 1000;
    void audio.current.play();
  };
  const session = bundle?.session;
  return (
    <main className="screen report">
      <div className="title-row">
        <div className="page-title">
          {session && (
            <span className="hint">
              {MODES[session.mode].label} · {reportDate(session.createdAt)}
              {session.durationMs !== null && ` · ${clock(session.durationMs)} spoken`}
              {session.attempt > 1 && ` · attempt ${session.attempt}`}
            </span>
          )}
          <h1>{session ? topicTitle(session.topicId) : 'Report'}</h1>
        </div>
        {bundle?.transcript && <audio ref={audio} controls preload="auto" src={`media://session/${sessionId}/audio.wav`} aria-label="Play whole speech" />}
      </div>
      {error && <p role="alert">{error}</p>}
      {bundle ? <ReportView bundle={bundle} previous={previous} onSeek={seek} onReanalyse={onReanalyse} onCoach={coach} onRetry={() => onRetry(bundle.session)} /> : !error && <p role="status">Loading…</p>}
    </main>
  );
}
