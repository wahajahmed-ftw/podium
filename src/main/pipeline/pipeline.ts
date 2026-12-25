import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  STAGES,
  type EventName,
  type Events,
  type Metrics,
  type SessionStatus,
  type StageName,
  type StageStatus,
  type Word,
} from '@shared/bridge-contract/bridge-contract';
import type { FaceAnalysis } from '@core/face-metrics/face-metrics';
import type { LocalReport } from '@core/local-report/local-report';
import { headline } from '@core/progress/progress';
import type { Logger } from '@main/logger/logger';
import { saveScores, sessionDir } from '@main/session-store/session-store';
import type { SidecarClient } from '@main/sidecar-client/sidecar-client';
import type { Coach } from './stages/coach';
import { decode } from './stages/decode';
import { face } from './stages/face';
import { localReport } from './stages/local-report';
import { metrics } from './stages/metrics';
import { signal, type Signal } from './stages/signal';
import { transcribe } from './stages/transcribe';

/** Each stage's result, kept as JSON in its output file. */
export interface Results {
  decode?: { durationMs: number };
  transcribe?: { words: Word[] };
  signal?: Signal;
  face?: FaceAnalysis;
  metrics?: Metrics;
  localReport?: LocalReport;
}
interface Ctx {
  dir: string;
  results: Results;
  /** Why an optional stage failed, for the fields it leaves null. */
  errors: Partial<Record<StageName, string>>;
  sidecar: Pick<SidecarClient, 'call'>;
  signal: AbortSignal;
}
export interface Stage<N extends StageName> {
  name: N;
  /** Files in the session folder whose bytes, with the version, make the cache key. */
  inputs: string[];
  /** The JSON file in the session folder that keeps the result. */
  output: string;
  version(ctx: Ctx): Promise<string>;
  /** A reason not to run, given the earlier results and the session folder. */
  skip?(results: Results, dir: string): string | undefined;
  /** On a first analysis a failure doesn't stop later stages: they run with this stage's fields null and a reason. */
  optional?: boolean;
  run(ctx: Ctx): Promise<NonNullable<Results[N]>>;
}

/** Groups run in order; the stages within a group depend only on earlier groups, so they run in parallel. face needs only its frames. */
const PIPELINE: Stage<StageName>[][] = [[decode, face], [transcribe, signal], [metrics], [localReport]];

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const keyFile = (dir: string, stage: StageName) => path.join(dir, `${stage}.key`);
const readText = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};
const fileHash = (file: string) => {
  try {
    return sha256(readFileSync(file));
  } catch {
    return 'missing'; // an optional stage's output that was never made
  }
};
/** A finished report keeps its status and outputs when a re-run fails or is cancelled. */
const FINISHED: SessionStatus[] = ['local_ready', 'too_short'];

export interface PipelineDeps {
  db: Database.Database;
  root: string;
  sidecar: Pick<SidecarClient, 'call'>;
  emit<E extends EventName>(event: E, payload: Events[E]): void;
  log: Logger;
  /** Tier 2: started once the local report is ready; it never changes the report or the status. */
  coach: Pick<Coach, 'start'>;
  now?: () => number;
}

/** One job per session: stages with content-keyed caches, one AbortController, every status change recorded and emitted. */
export function createPipeline({ db, root, sidecar, emit, log, coach, now = Date.now }: PipelineDeps) {
  const jobs = new Map<string, { abort: AbortController; done: Promise<void> }>();

  const record = (sessionId: string, stage: StageName, status: StageStatus, extra: { key?: string; error?: string } = {}) => {
    const t = now();
    db.prepare(
      `insert into stage_runs (session_id, stage, status, cache_key, error, started_at, finished_at) values (?, ?, ?, ?, ?, ?, ?)
       on conflict (session_id, stage) do update set status = excluded.status, cache_key = coalesce(excluded.cache_key, cache_key),
         error = excluded.error, started_at = coalesce(excluded.started_at, started_at), finished_at = excluded.finished_at`,
    ).run(sessionId, stage, status, extra.key ?? null, extra.error ?? null, status === 'running' ? t : null, ['pending', 'running'].includes(status) ? null : t);
    emit('analysis.stage', { sessionId, stage, status, ...(extra.error && { error: extra.error }) });
  };
  const setStatus = (sessionId: string, status: string) => db.prepare('update sessions set status = ? where id = ?').run(status, sessionId);
  /** The finished report's headline numbers, next focus and scores, copied into the row so History never opens files. */
  const saveResults = (sessionId: string, { metrics: m, transcribe: t, localReport: report }: Results) => {
    saveScores(db, root, sessionId); // keeps the Claude part of the last coaching, as the report does
    // No words heard: zeros would read as a 0 wpm speech in the trends, so nothing is measured.
    const h = m && t?.words.length ? headline(m) : null;
    db.prepare(
      `update sessions set wpm = ?, fillers_per_min = ?, long_pauses = ?, pitch_sd_st = ?, eye_contact_pct = ?, next_focus = ? where id = ?`,
    ).run(
      h?.wpm ?? null,
      h?.fillersPerMin ?? null,
      h ? (m!.pauses?.longCount ?? null) : null,
      h?.pitchSdSt ?? null,
      h?.eyeContactPct ?? null,
      report?.nextFocus?.key ?? null,
      sessionId,
    );
  };

  async function run(sessionId: string, signal: AbortSignal, kept: SessionStatus | undefined): Promise<void> {
    const dir = sessionDir(root, sessionId);
    const ctx: Ctx = { dir, results: {}, errors: {}, sidecar, signal };
    let failed = false;

    const runStage = async (stage: Stage<StageName>) => {
      const reason = failed ? 'An earlier stage failed' : stage.skip?.(ctx.results, dir);
      if (reason) return record(sessionId, stage.name, 'skipped', { error: reason });
      record(sessionId, stage.name, 'running');
      try {
        const version = await stage.version(ctx);
        const key = sha256([version, ...stage.inputs.map((f) => fileHash(path.join(dir, f)))].join('\n'));
        const output = path.join(dir, stage.output);
        if (readText(keyFile(dir, stage.name)) === key && statSync(output, { throwIfNoEntry: false })) {
          (ctx.results as Record<string, unknown>)[stage.name] = JSON.parse(readFileSync(output, 'utf8'));
          return record(sessionId, stage.name, 'cached', { key });
        }
        const value = await stage.run(ctx);
        if (signal.aborted) throw new Error('Cancelled');
        writeFileSync(output, JSON.stringify(value));
        writeFileSync(keyFile(dir, stage.name), key); // last, so a half-written output is never taken as cached
        (ctx.results as Record<string, unknown>)[stage.name] = value;
        record(sessionId, stage.name, 'done', { key });
      } catch (err) {
        const error = signal.aborted ? 'Cancelled' : err instanceof Error ? err.message : String(err);
        log.warn(`stage ${stage.name} failed`, { sessionId, error });
        record(sessionId, stage.name, 'failed', { error });
        ctx.errors[stage.name] = error;
        // An optional stage only spares a first analysis; re-running a finished report never replaces its outputs with nulls.
        if (!stage.optional || kept) failed = true;
      }
    };

    for (const stage of PIPELINE.flat()) record(sessionId, stage.name, 'pending');
    for (const group of PIPELINE) {
      await Promise.all(group.map(runStage));
      if (signal.aborted) return void setStatus(sessionId, kept ?? 'recorded');
    }
    if (failed) return void setStatus(sessionId, kept ?? 'failed');
    const { decode: decoded, metrics: m, transcribe: t } = ctx.results;
    saveResults(sessionId, ctx.results);
    setStatus(sessionId, m ? 'local_ready' : 'too_short');
    log.info('analysis done', { sessionId, durationMs: decoded?.durationMs });
    // Queued before the event, so the report the event opens already sees coaching under way. No words: nothing to coach.
    try {
      if (m && t?.words.length) void coach.start(sessionId);
    } catch (err) {
      log.warn('coaching not started', err); // never the report's problem
    }
    emit('analysis.localReady', { sessionId });
  }

  function start(sessionId: string): Promise<void> {
    const running = jobs.get(sessionId);
    if (running) return running.done;
    const status = db.prepare('select status from sessions where id = ?').pluck().get(sessionId) as SessionStatus | undefined;
    if (status === undefined) throw new Error('Unknown session');
    if (status === 'recording') throw new Error('That speech is still recording');
    if (status === 'abandoned') throw new Error('That session was never recorded');
    const kept = FINISHED.includes(status) ? status : undefined;
    // A finished report keeps its status while re-run, so crash recovery (analysing → recorded) can never downgrade it.
    if (!kept) setStatus(sessionId, 'analysing');
    const abort = new AbortController();
    const done = run(sessionId, abort.signal, kept)
      .catch((err) => {
        log.error('analysis crashed', err);
        setStatus(sessionId, kept ?? 'failed');
      })
      .finally(() => jobs.delete(sessionId));
    jobs.set(sessionId, { abort, done });
    return done;
  }

  return {
    /** Starts (or joins) the session's job; resolves when it ends. Throws at once for an unknown or still-recording session. */
    start,
    cancel(sessionId: string): void {
      jobs.get(sessionId)?.abort.abort();
    },
    /** Forgets the cache from `fromStage` on, then runs; earlier stages stay cached. */
    rerun(sessionId: string, fromStage: StageName): Promise<void> {
      if (jobs.has(sessionId)) throw new Error('Already analysing');
      for (const stage of STAGES.slice(STAGES.indexOf(fromStage))) rmSync(keyFile(sessionDir(root, sessionId), stage), { force: true });
      return start(sessionId);
    },
  };
}
export type Pipeline = ReturnType<typeof createPipeline>;
