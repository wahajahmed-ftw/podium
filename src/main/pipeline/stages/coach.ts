import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CoachResult, EventName, Events, Metrics, Word } from '@shared/bridge-contract/bridge-contract';
import { coachPayload, EFFORT, Feedback, FEEDBACK_SCHEMA, MODEL, PROMPT_VERSION, SYSTEM_PROMPT, validateFeedback } from '@core/coaching/coaching';
import type { LocalReport } from '@core/local-report/local-report';
import { topicTitle } from '@core/topics/topics';
import type { ClaudeRunner } from '@main/claude-runner/claude-runner';
import type { Logger } from '@main/logger/logger';
import { saveScores, sessionDir } from '@main/session-store/session-store';

export interface CoachDeps {
  db: Database.Database;
  root: string;
  claude: Pick<ClaudeRunner, 'run'>;
  emit<E extends EventName>(event: E, payload: Events[E]): void;
  log: Logger;
  now?: () => number;
}

/**
 * Tier 2, the coach stage: the payload goes to `claude -p`, the answer is validated, and
 * feedback.json keeps the outcome. It only ever adds files: the local report, metrics and status are never touched.
 * One run at a time. coach.key holds the last payload's key (payload + prompt version + model + effort): an automatic run
 * for that payload never calls Claude again, whatever the outcome; a manual re-run does, unless it succeeded.
 */
export function createCoach({ db, root, claude, emit, log, now = Date.now }: CoachDeps) {
  const queued = new Map<string, Promise<void>>();
  let queue: Promise<void> = Promise.resolve();

  async function coach(sessionId: string, manual: boolean): Promise<CoachResult> {
    const dir = sessionDir(root, sessionId);
    const file = (name: string) => path.join(dir, name);
    const read = <T>(name: string): T => JSON.parse(readFileSync(file(name), 'utf8'));
    const row = db.prepare('select mode, topic_id as topicId, speech_secs as speechSecs from sessions where id = ?').get(sessionId) as
      | { mode: string; topicId: string; speechSecs: number }
      | undefined;
    if (!row) throw new Error('Unknown session'); // deleted while it waited
    const { words } = read<{ words: Word[] }>('transcript.json');
    if (!words.length) throw new Error('No words were heard, so there is nothing to coach.');
    const input = coachPayload({
      mode: row.mode,
      topic: topicTitle(row.topicId),
      speechSecs: row.speechSecs,
      words,
      metrics: read<Metrics>('metrics.json'),
      localReport: read<LocalReport>('local-report.json'),
    });
    const key = createHash('sha256').update([input, PROMPT_VERSION, MODEL, EFFORT].join('\n')).digest('hex');
    let [last, previous]: (CoachResult | undefined)[] = [];
    try {
      previous = read<CoachResult>('feedback.json');
      last = readFileSync(file('coach.key'), 'utf8') === key ? previous : undefined;
    } catch {
      last = undefined;
    }
    if (last && (!manual || last.outcome === 'ok')) return last;

    writeFileSync(file('claude-input.json'), input); // first: what is shown as sent is what was sent
    const started = now();
    const run = await claude.run({ prompt: input, system: SYSTEM_PROMPT, schema: FEEDBACK_SCHEMA, model: MODEL, effort: EFFORT });
    log.info('coaching ran', { sessionId, outcome: run.outcome, ...run.stats });
    if (run.raw) writeFileSync(file('claude-raw.json'), run.raw);
    let result: CoachResult;
    if (run.outcome !== 'ok') result = { outcome: run.outcome, message: run.message };
    else {
      const parsed = Feedback.safeParse(run.output);
      if (!parsed.success) {
        log.warn('coaching answer has the wrong shape', { sessionId, issues: parsed.error.issues });
        result = { outcome: 'error', message: "Claude's answer was not in the expected shape." };
      } else {
        const { feedback, dropped } = validateFeedback(parsed.data, words);
        if (dropped.length) log.warn('coaching items dropped', { sessionId, dropped });
        result = { outcome: 'ok', feedback };
      }
    }
    // A failure never throws away good coaching: the last successful run's feedback stays, shown under the failure notice.
    if (result.outcome !== 'ok' && previous?.feedback) result = { ...result, feedback: previous.feedback };
    writeFileSync(file('feedback.json'), JSON.stringify(result));
    writeFileSync(file('coach.key'), key); // last, so a half-written feedback.json is never taken as this payload's
    // The wait as they see it (auth gate included, not just Claude's duration_ms): the median of the last 5 is the loader's "Usually about N s".
    const finished = now();
    db.prepare(
      `insert into stage_runs (session_id, stage, status, started_at, finished_at) select id, 'coach', ?, ?, ? from sessions where id = ?
       on conflict (session_id, stage) do update set status = excluded.status, started_at = excluded.started_at, finished_at = excluded.finished_at`,
    ).run(result.outcome === 'ok' ? 'done' : 'failed', started, finished, sessionId);
    saveScores(db, root, sessionId); // Claude's part of scores_json: never the local report, metrics or status
    return result;
  }

  return {
    /** Queues coaching (or joins the session's queued run); resolves after coach.done is emitted. Never rejects. */
    start(sessionId: string, { manual = false } = {}): Promise<void> {
      const joined = queued.get(sessionId);
      if (joined) return joined;
      const status = db.prepare('select status from sessions where id = ?').pluck().get(sessionId);
      if (status !== 'local_ready') throw new Error(status === undefined ? 'Unknown session' : 'This speech has no report to coach yet.');
      const done = queue
        .then(() => coach(sessionId, manual))
        .then(
          (r): Omit<Events['coach.done'], 'sessionId'> => (r.outcome === 'ok' ? { outcome: 'ok' } : { outcome: r.outcome, message: r.message }),
          (err: unknown) => {
            log.error('coaching crashed', err);
            return { outcome: 'error' as const, message: err instanceof Error ? err.message : String(err) };
          },
        )
        .then((outcome) => {
          queued.delete(sessionId); // before the event, so a session.get it prompts no longer says coaching
          emit('coach.done', { sessionId, ...outcome });
        });
      queued.set(sessionId, done);
      queue = done.catch(() => {}); // one failed emit must not poison the queue
      return done;
    },
    running: (sessionId: string): boolean => queued.has(sessionId),
  };
}
export type Coach = ReturnType<typeof createCoach>;
