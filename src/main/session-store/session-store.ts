import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { SessionId, type CoachResult, type Metrics, type Request, type Responses, type SessionBundle, type SessionRow } from '@shared/bridge-contract/bridge-contract';
import { progressSummary, type ProgressRow } from '@core/progress/progress';
import { SCORING_VERSION, scoresFor } from '@core/scores/scores';
import { TOO_SHORT_MS } from '@core/thresholds/thresholds';

export const RECORDING = 'recording.webm';
const PART = `${RECORDING}.part`;
/** The renderer's camera features (session.saveFace); only written when the camera was on. */
export const FACE_FRAMES = 'face-frames.json';

/** The only way a session folder is named: from a validated uuid, so no id can reach outside `root`. */
export const sessionDir = (root: string, id: string): string => path.join(root, SessionId.parse(id));

const SELECT_ROW = `select id, created_at as createdAt, mode, topic_id as topicId, speech_secs as speechSecs, duration_ms as durationMs, status,
  attempt, retry_of as retryOf, next_focus as nextFocus, json_extract(scores_json, '$.overall') as overall from sessions`;

/** The coaching wait the loader expects before any run is recorded. */
export const COACH_DEFAULT_MS = 20_000;

const readJson = (dir: string, name: string) => {
  try {
    return JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
  } catch {
    return null; // not made yet, or half-written
  }
};

/**
 * scores_json from the session's files, so it always matches what the report shows: calculated from metrics.json, plus
 * Claude's ratings when feedback.json holds coach-v2 ones. Null when no words were heard (nothing was measured).
 */
export function saveScores(db: Database.Database, root: string, sessionId: string): void {
  const dir = sessionDir(root, sessionId);
  const metrics = readJson(dir, 'metrics.json') as Metrics | null;
  const coach = readJson(dir, 'feedback.json') as CoachResult | null;
  const scores = metrics && readJson(dir, 'transcript.json')?.words?.length ? scoresFor(metrics, coach?.feedback?.ratings) : null;
  db.prepare('update sessions set scores_json = ? where id = ?').run(scores && JSON.stringify(scores), sessionId);
}

/**
 * The highest attempt in a retry chain: up through retry_of to the topmost session still there (the first attempt, unless
 * it was deleted), then down through every retry of it.
 */
const CHAIN_MAX_ATTEMPT = `with recursive
  up(id, retry_of) as (select id, retry_of from sessions where id = ?
    union select s.id, s.retry_of from sessions s join up on s.id = up.retry_of),
  down(id) as (select id from up where retry_of is null or retry_of not in (select id from sessions)
    union select s.id from sessions s join down on s.retry_of = down.id)
  select max(attempt) from sessions where id in (select id from down)`;

/** Session rows (SQLite) plus their folders under `root`. `now` is injectable for tests. */
export function openSessionStore(db: Database.Database, root: string, now = Date.now) {
  /** A session that never got any audio: kept as `abandoned` when it has research notes, deleted otherwise. */
  const dropUnrecorded = (id: string) => {
    rmSync(sessionDir(root, id), { recursive: true, force: true }); // only the empty part file; notes live in the row
    if ((db.prepare('select notes from sessions where id = ?').pluck().get(id) as string | null | undefined)?.trim()) db.prepare("update sessions set status = 'abandoned' where id = ?").run(id);
    else db.prepare('delete from sessions where id = ?').run(id);
  };

  // The app died mid-recording: keep what reached disk (all but the last second) as a finished recording,
  // or drop the session when nothing reached disk.
  for (const id of db.prepare("select id from sessions where status = 'recording'").pluck().all() as string[]) {
    const part = path.join(sessionDir(root, id), PART);
    if (statSync(part, { throwIfNoEntry: false })?.size) {
      renameSync(part, path.join(sessionDir(root, id), RECORDING));
      db.prepare("update sessions set status = 'recorded' where id = ?").run(id);
    } else dropUnrecorded(id);
  }
  // The app died mid-analysis: the session can simply be analysed again.
  db.prepare("update sessions set status = 'recorded' where status = 'analysing'").run();

  /** Sessions recording in this process, and the seq each expects next. A session not here takes no chunks. */
  const nextSeq = new Map<string, number>();
  const recording = (id: string) => {
    const seq = nextSeq.get(id);
    if (seq === undefined) throw new Error('Unknown session, or not recording');
    return seq;
  };

  /** Speeches scored under another SCORING_VERSION, or before scores out of 10, are scored again from their files (once each). */
  const rescore = () => {
    const stale = db
      .prepare(
        `select id from sessions where status = 'local_ready' and next_focus is not 'too_short'
           and coalesce(json_extract(scores_json, '$.scoringVersion'), 0) <> ?`,
      )
      .pluck()
      .all(SCORING_VERSION) as string[];
    for (const id of stale) saveScores(db, root, id);
  };

  return {
    create(request: Request<'session.create'>): Responses['session.create'] {
      const { mode, topicId, speechSecs, retryOf = null } = request;
      // A retry is the same topic in the same mode, one attempt past the highest in its chain.
      const retried = retryOf && (db.prepare('select mode, topic_id as topicId from sessions where id = ?').get(retryOf) as SessionRow | undefined);
      if (retryOf && !retried) throw new Error('Unknown session');
      if (retried && (retried.mode !== mode || retried.topicId !== topicId)) throw new Error('A retry is the same topic in the same mode');
      const attempt = retryOf ? (db.prepare(CHAIN_MAX_ATTEMPT).pluck().get(retryOf) as number) + 1 : 1;
      const sessionId = randomUUID();
      mkdirSync(sessionDir(root, sessionId), { recursive: true });
      writeFileSync(path.join(sessionDir(root, sessionId), PART), '');
      db.prepare(
        "insert into sessions (id, created_at, mode, topic_id, research_secs, speech_secs, retry_of, attempt, status) values (?, ?, ?, ?, ?, ?, ?, ?, 'recording')",
      ).run(sessionId, now(), mode, topicId, 'researchSecs' in request ? request.researchSecs : null, speechSecs, retryOf, attempt);
      nextSeq.set(sessionId, 0);
      return { sessionId, attempt };
    },

    /** Strictly in order: a repeated, skipped or out-of-order seq is refused, so the file is never shuffled or doubled. */
    appendChunk({ sessionId, seq, bytes }: Request<'session.appendChunk'>): void {
      const expected = recording(sessionId);
      if (seq !== expected) throw new Error(`Chunk ${seq} out of order, expected ${expected}`);
      appendFileSync(path.join(sessionDir(root, sessionId), PART), new Uint8Array(bytes));
      nextSeq.set(sessionId, seq + 1);
    },

    finish({ sessionId, durationMs, t0Epoch }: Request<'session.finishRecording'>): void {
      recording(sessionId);
      const dir = sessionDir(root, sessionId);
      writeFileSync(path.join(dir, 'recording.json'), JSON.stringify({ t0Epoch })); // when audio time 0 was, on the wall clock
      renameSync(path.join(dir, PART), path.join(dir, RECORDING));
      db.prepare('update sessions set duration_ms = ?, status = ? where id = ?').run(durationMs, durationMs < TOO_SHORT_MS ? 'too_short' : 'recorded', sessionId);
      nextSeq.delete(sessionId);
    },

    /** Camera features, saved once recording is done but before it is finished, so a finished speech never changes. */
    saveFace({ sessionId, face }: Request<'session.saveFace'>): void {
      recording(sessionId);
      writeFileSync(path.join(sessionDir(root, sessionId), FACE_FRAMES), JSON.stringify(face));
    },

    /** Deep research notes, saved as they type; they stay on the Mac and are never sent to Claude. */
    saveNotes({ sessionId, text }: Request<'session.saveNotes'>): void {
      if (!db.prepare('update sessions set notes = ? where id = ?').run(text, sessionId).changes) throw new Error('Unknown session');
    },

    /** They left before speaking (Deep research): refused once audio is arriving or for any session that isn't an unrecorded one. */
    abandon(sessionId: string): void {
      const status = db.prepare('select status from sessions where id = ?').pluck().get(sessionId);
      if (status === undefined) throw new Error('Unknown session');
      if (status !== 'recording' || !nextSeq.has(sessionId)) throw new Error('That is not an unrecorded session');
      if (nextSeq.get(sessionId)! > 0) throw new Error('That speech is already recording');
      nextSeq.delete(sessionId);
      dropUnrecorded(sessionId);
    },

    /** Topic ids of the last `n` sessions, newest first: the spin's exclusion window. */
    recentTopicIds(n: number): string[] {
      return db.prepare('select topic_id from sessions order by created_at desc limit ?').pluck().all(n) as string[];
    },

    list({ limit, before }: Request<'session.list'>): SessionRow[] {
      rescore();
      return db.prepare(`${SELECT_ROW} where created_at < ? order by created_at desc limit ?`).all(before ?? Number.MAX_SAFE_INTEGER, limit) as SessionRow[];
    },

    /** The row plus the analysis outputs written so far. */
    get(sessionId: string): Omit<SessionBundle, 'coaching'> {
      const session = db.prepare(`${SELECT_ROW} where id = ?`).get(sessionId) as SessionRow | undefined;
      if (!session) throw new Error('Unknown session');
      const text = (name: string) => {
        try {
          return readFileSync(path.join(sessionDir(root, sessionId), name), 'utf8');
        } catch {
          return null;
        }
      };
      const read = (name: string) => readJson(sessionDir(root, sessionId), name);
      // The median of the last 5 successful coaching runs, for the loader's "Usually about N s".
      const runs = (db.prepare("select finished_at - started_at from stage_runs where stage = 'coach' and status = 'done' order by finished_at desc limit 5").pluck().all() as number[]).sort((a, b) => a - b);
      const median = runs.length ? (runs[(runs.length - 1) >> 1] + runs[runs.length >> 1]) / 2 : COACH_DEFAULT_MS;
      return {
        session,
        transcript: read('transcript.json')?.words ?? null,
        metrics: read('metrics.json'),
        localReport: read('local-report.json'),
        coach: read('feedback.json'),
        claudeInput: text('claude-input.json'),
        coachTypicalMs: median,
      };
    },

    /** Streak, trends and Work on next over every session. */
    progress() {
      rescore();
      // shortcut: reads every row's few columns; add a created_at cutoff if History ever reaches tens of thousands of sessions.
      const rows = db
        .prepare(
          `select created_at as createdAt, status, wpm, fillers_per_min as fillersPerMin, pitch_sd_st as pitchSdSt, eye_contact_pct as eyeContactPct,
             next_focus as nextFocus, scores_json as scores from sessions order by created_at desc`,
        )
        .all()
        .map((r) => ({ ...(r as ProgressRow), scores: JSON.parse((r as { scores: string | null }).scores ?? 'null') }));
      return progressSummary(rows, now());
    },

    /** Row first, then folder, in one transaction: if the folder can't be removed the row comes back. */
    remove(sessionId: string): void {
      db.transaction(() => {
        if (!db.prepare('delete from sessions where id = ?').run(sessionId).changes) throw new Error('Unknown session');
        rmSync(sessionDir(root, sessionId), { recursive: true, force: true });
      })();
      nextSeq.delete(sessionId);
    },
  };
}

export type SessionStore = ReturnType<typeof openSessionStore>;
