import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { STAGES, type EventName, type Events } from '@shared/bridge-contract/bridge-contract';
import { BLENDSHAPES } from '@core/face-metrics/face-metrics';
import { THRESHOLDS_VERSION } from '@core/thresholds/thresholds';
import { migrate } from '@main/db/db';
import { openSessionStore } from '@main/session-store/session-store';
import { createPipeline } from './pipeline';

// The thresholds version, swappable so a test can bump it.
const thresholds = vi.hoisted(() => ({ bump: 0 }));
vi.mock('@core/thresholds/thresholds', async (importOriginal) => {
  const real = await importOriginal<typeof import('@core/thresholds/thresholds')>();
  return {
    ...real,
    get THRESHOLDS_VERSION() {
      return real.THRESHOLDS_VERSION + thresholds.bump;
    },
  };
});

const NEW = { mode: 'off-the-cuff', topicId: 'placeholder', speechSecs: 60 } as const;
const WORDS = [
  { id: 0, text: 'So', startMs: 0, endMs: 200 },
  { id: 1, text: '[um]', startMs: 300, endMs: 600 },
  { id: 2, text: 'dashboards', startMs: 700, endMs: 1200 },
  { id: 3, text: '[uh]', startMs: 1300, endMs: 1500 },
];
/** What emit was called with, as a union narrowed by event name. */
type Emitted = { [E in EventName]: { event: E; payload: Events[E] } }[EventName];
/** The finished report's outputs, which a failed or cancelled re-run must leave alone. */
const outputs = (root: string, id: string) => ['metrics.json', 'local-report.json'].map((f) => readFileSync(path.join(root, id, f), 'utf8'));
const log = { info: () => {}, warn: () => {}, error: () => {} };

/** 2 s of signal: loud, then quiet from 1000 ms; a steady 120 Hz voice for the first second. */
const SIGNAL = {
  rmsHopMs: 50,
  rms: Array.from({ length: 40 }, (_, i) => (i < 20 ? 0.2 : 0.001)),
  f0HopMs: 10,
  f0: Array.from({ length: 200 }, (_, i) => (i < 100 ? 120 : null)),
};

/** An in-process sidecar double: decode writes a wav derived from the recording; transcribe answers WORDS; signal answers SIGNAL. */
function fakeSidecar(durationMs = 60_000) {
  const calls: string[] = [];
  let hold: ((v: unknown) => void) | undefined;
  return {
    calls,
    holdTranscribe: false,
    failTranscribe: false,
    failSignal: false,
    release: () => hold?.({ words: WORDS }),
    async call(op: string, args: Record<string, string> = {}): Promise<never> {
      calls.push(op);
      if (op === 'health') return { engine: 'fake-1', model: 'm', backend: 'b' } as never;
      if (op === 'signal') {
        if (this.failSignal) throw new Error('pYIN ran out of memory');
        return SIGNAL as never;
      }
      if (op === 'transcribe' && this.failTranscribe) throw new Error('The model is not downloaded');
      if (op === 'decode') {
        const input = readFileSync(args.input);
        if (!input.length) throw new Error('The recording is empty, so there is no audio to analyse.');
        writeFileSync(args.output, Buffer.concat([Buffer.from('WAV'), input]));
        return { durationMs } as never;
      }
      if (this.holdTranscribe)
        return new Promise((resolve) => (hold = resolve as never)); // its reply races the cancel
      return { words: WORDS } as never;
    },
  };
}

function setup(sidecar = fakeSidecar()) {
  const db = new Database(':memory:');
  migrate(db);
  const root = mkdtempSync(path.join(tmpdir(), 'coach-pipeline-'));
  const sessions = openSessionStore(db, root);
  const events: Emitted[] = [];
  const coached: string[] = [];
  const coach = { start: async (id: string) => void coached.push(id) };
  const pipeline = createPipeline({ db, root, sidecar, log, coach, emit: (event, payload) => events.push({ event, payload } as Emitted) });
  const record = (bytes = [1, 2, 3], durationMs = 60_000) => {
    const { sessionId } = sessions.create(NEW);
    if (bytes.length) sessions.appendChunk({ sessionId, seq: 0, bytes: new Uint8Array(bytes).buffer });
    sessions.finish({ sessionId, durationMs, t0Epoch: 1 });
    return sessionId;
  };
  const statuses = () => events.flatMap((e) => (e.event === 'analysis.stage' ? [`${e.payload.stage}:${e.payload.status}`] : []));
  const stageRuns = (id: string) => db.prepare('select stage, status, error from stage_runs where session_id = ? order by rowid').all(id);
  /** Each stage's last final status, in STAGES order (transcribe and signal settle in either order). */
  const settled = () =>
    STAGES.flatMap((stage) => statuses().filter((st) => st.startsWith(`${stage}:`) && !/pending|running/.test(st)).slice(-1));
  return { db, root, sessions, pipeline, events, sidecar, record, statuses, stageRuns, settled, coached };
}

describe('pipeline: decode → transcribe ∥ signal → metrics → localReport', () => {
  it('runs each stage, keeps the outputs, and the decoded length decides (not the renderer’s too-short flag)', async () => {
    const t = setup();
    const id = t.record([1, 2, 3], 5_000); // the renderer thought 5 s; the decoded audio is 60 s
    await t.pipeline.start(id);

    expect(t.statuses().slice(0, 11)).toEqual([
      'decode:pending', 'face:pending', 'transcribe:pending', 'signal:pending', 'metrics:pending', 'localReport:pending',
      'decode:running', 'face:skipped', 'decode:done', 'transcribe:running', 'signal:running',
    ]);
    // after both transcribe and signal
    expect(t.statuses().slice(-4)).toEqual(['metrics:running', 'metrics:done', 'localReport:running', 'localReport:done']);
    expect(t.settled()).toEqual(['decode:done', 'transcribe:done', 'signal:done', 'face:skipped', 'metrics:done', 'localReport:done']);
    expect(t.events.at(-1)).toEqual({ event: 'analysis.localReady', payload: { sessionId: id } });
    const bundle = t.sessions.get(id);
    expect(bundle.session.status).toBe('local_ready');
    expect(bundle.transcript).toEqual(WORDS);
    expect(bundle.metrics).toMatchObject({ durationMs: 60_000, fillers: { count: 2, perMin: 2, band: 'ok' }, unavailable: {} });
    expect(bundle.metrics?.pauses?.pauses).toEqual([]); // the fixture's gaps are all under 0.3 s
    expect(bundle.metrics?.pitch?.flatStretches).toEqual([]); // 1 s of voice: no 5 s window
    expect(t.db.prepare('select fillers_per_min from sessions where id = ?').pluck().get(id)).toBe(2);
    // Built from the transcript and the metrics: a quick start to praise; the two fillers 0.7 s apart are a hesitation.
    expect(bundle.localReport).toMatchObject({ strength: { key: 'quick_start', evidence: [{ startWordId: 0, endWordId: 3 }] }, nextFocus: { key: 'hesitation' } });
    expect(t.stageRuns(id)).toEqual(['decode', 'face', 'transcribe', 'signal', 'metrics', 'localReport'].map((stage) => ({ stage, status: stage === 'face' ? 'skipped' : 'done', error: stage === 'face' ? 'The camera was off' : null })));
  });

  it('a second run with unchanged inputs marks every stage cached and calls neither decode nor transcribe', async () => {
    const t = setup();
    const id = t.record();
    await t.pipeline.start(id);
    t.sidecar.calls.length = 0;
    t.events.length = 0;
    await t.pipeline.start(id);
    expect(t.settled()).toEqual(['decode:cached', 'transcribe:cached', 'signal:cached', 'face:skipped', 'metrics:cached', 'localReport:cached']);
    expect(t.sidecar.calls.filter((op) => op !== 'health')).toEqual([]);
    expect(t.sessions.get(id).metrics?.fillers.count).toBe(2);
  });

  it('rerun from a stage reruns it and everything after, and keeps the earlier stages cached', async () => {
    const t = setup();
    const id = t.record();
    await t.pipeline.start(id);
    t.sidecar.calls.length = 0;
    t.events.length = 0;
    await t.pipeline.rerun(id, 'transcribe');
    expect(t.settled()).toEqual(['decode:cached', 'transcribe:done', 'signal:done', 'face:skipped', 'metrics:done', 'localReport:done']);
    expect(t.sidecar.calls).toContain('transcribe');
    expect(t.sidecar.calls).not.toContain('decode');
  });

  it('a changed transcript invalidates metrics (its key hashes its inputs)', async () => {
    const t = setup();
    const id = t.record();
    await t.pipeline.start(id);
    writeFileSync(path.join(t.root, id, 'transcript.json'), JSON.stringify({ words: WORDS.slice(0, 2) }));
    t.events.length = 0;
    await t.pipeline.start(id);
    expect(t.statuses()).toContain('metrics:done');
    expect(t.sessions.get(id).metrics?.fillers.count).toBe(1);
  });

  it('under 15 s of decoded audio: transcription is skipped, never called, and the session is too short', async () => {
    const t = setup(fakeSidecar(14_999));
    const id = t.record([1, 2, 3], 60_000);
    await t.pipeline.start(id);
    expect(t.statuses().slice(6)).toEqual([
      'decode:running', 'face:skipped', 'decode:done', 'transcribe:skipped', 'signal:skipped', 'metrics:skipped', 'localReport:running', 'localReport:done',
    ]);
    expect(t.sidecar.calls).not.toContain('transcribe');
    expect(t.sidecar.calls).not.toContain('signal');
    expect(t.sessions.get(id)).toMatchObject({
      session: { status: 'too_short' },
      transcript: null,
      metrics: null,
      localReport: { strength: null, fixes: [{ key: 'too_short' }], nextFocus: { key: 'too_short' } },
    });
    expect(t.events.at(-1)?.event).toBe('analysis.localReady');
  });

  it('exactly 15 s of decoded audio is long enough to transcribe', async () => {
    const t = setup(fakeSidecar(15_000));
    await t.pipeline.start(t.record());
    expect(t.statuses()).toContain('transcribe:done');
  });

  it('an empty recording fails decode with a plain reason, skips the rest, and marks the session failed', async () => {
    const t = setup();
    const id = t.record([]);
    await t.pipeline.start(id);
    expect(t.events.find((e) => e.event === 'analysis.stage' && e.payload.stage === 'decode' && e.payload.status === 'failed')?.payload).toMatchObject({
      error: 'The recording is empty, so there is no audio to analyse.',
    });
    expect(t.statuses().slice(-4)).toEqual(['transcribe:skipped', 'signal:skipped', 'metrics:skipped', 'localReport:skipped']);
    expect(t.sessions.get(id).session.status).toBe('failed');
    expect(t.events.some((e) => e.event === 'analysis.localReady')).toBe(false);
    expect(t.stageRuns(id)[0]).toMatchObject({ stage: 'decode', status: 'failed' });
  });

  it('cancel stops the job mid-transcribe: nothing is cached, the session is back to recorded, and the next run transcribes again', async () => {
    const sidecar = fakeSidecar();
    sidecar.holdTranscribe = true;
    const t = setup(sidecar);
    const id = t.record();
    const job = t.pipeline.start(id);
    expect(t.pipeline.start(id)).toBe(job); // a second start joins the running job
    await new Promise((r) => setTimeout(r, 20));
    t.pipeline.cancel(id);
    sidecar.release();
    await job;
    expect(t.statuses().at(-1)).toBe('transcribe:failed');
    expect(t.events.some((e) => e.event === 'analysis.localReady')).toBe(false);
    expect(t.sessions.get(id).session.status).toBe('recorded');
    expect(existsSync(path.join(t.root, id, 'transcript.json'))).toBe(false);
    expect(t.sidecar.calls.filter((op) => op === 'decode')).toHaveLength(1);

    sidecar.holdTranscribe = false;
    t.events.length = 0;
    await t.pipeline.start(id);
    expect(t.statuses()).toContain('transcribe:done');
  });

  it('signal runs alongside transcribe: it finishes while transcription is still going', async () => {
    const sidecar = fakeSidecar();
    sidecar.holdTranscribe = true;
    const t = setup(sidecar);
    const job = t.pipeline.start(t.record());
    await new Promise((r) => setTimeout(r, 20));
    expect(t.statuses().slice(-3)).toEqual(['transcribe:running', 'signal:running', 'signal:done']);
    sidecar.release();
    await job;
    expect(t.settled().slice(-2)).toEqual(['metrics:done', 'localReport:done']);
  });

  it('camera on: the face stage reads the saved frames and the metrics carry the face; a bad frames file fails only the face stage', async () => {
    const t = setup();
    const looking = { yaw: 0, pitch: 0, roll: 0, blendshapes: Object.fromEntries(BLENDSHAPES.map((n) => [n, 0])), cx: 0.5, cy: 0.5, size: 0.3 };
    const frames = Array.from({ length: 30 }, (_, i) => ({ t: i * 100, face: i < 10 ? looking : { ...looking, yaw: 40 } }));
    const withFace = (face: object) => {
      const { sessionId } = t.sessions.create(NEW);
      t.sessions.appendChunk({ sessionId, seq: 0, bytes: new Uint8Array([1]).buffer });
      t.sessions.saveFace({ sessionId, face: face as never });
      t.sessions.finish({ sessionId, durationMs: 60_000, t0Epoch: 1 });
      return sessionId;
    };
    const good = withFace({ delegate: 'GPU', baseline: looking, frames });
    await t.pipeline.start(good);
    expect(t.settled()).toContain('face:done');
    // WORDS run 0–1.5 s: the face looked away from 1.0 s, and the look-away (to 2.9 s) is past the speech.
    expect(t.sessions.get(good).metrics?.face).toMatchObject({ delegate: 'GPU', eyeContactPct: 50, lookAways: [{ startMs: 1000, endMs: 2900 }] });

    t.events.length = 0;
    const bad = withFace({ delegate: 'GPU', baseline: looking, frames: [] }); // valid shape, nothing to analyse
    await t.pipeline.start(bad);
    expect(t.settled()).toEqual(['decode:done', 'transcribe:done', 'signal:done', 'face:failed', 'metrics:done', 'localReport:done']);
    const { session, metrics } = t.sessions.get(bad);
    expect(session.status).toBe('local_ready');
    expect(metrics?.face).toBeNull();
    expect(metrics?.unavailable.face).toBe('Camera analysis failed: No camera frames were recorded.');
  });

  it('a failed signal does not fail the report: pace still shows, and pauses and pitch are null with the reason', async () => {
    const sidecar = fakeSidecar();
    sidecar.failSignal = true;
    const t = setup(sidecar);
    const id = t.record();
    await t.pipeline.start(id);
    expect(t.settled()).toEqual(['decode:done', 'transcribe:done', 'signal:failed', 'face:skipped', 'metrics:done', 'localReport:done']);
    const { session, metrics } = t.sessions.get(id);
    expect(session.status).toBe('local_ready');
    expect(t.events.at(-1)?.event).toBe('analysis.localReady');
    expect(metrics?.pace.wpm).toBeGreaterThan(0);
    expect(metrics).toMatchObject({ pauses: null, pitch: null });
    expect(metrics?.unavailable.pitch).toContain('pYIN ran out of memory');
    expect(metrics?.unavailable.pauses).toContain('pYIN ran out of memory');

    // Once signal works, metrics is recomputed with it, even though transcript and audio are unchanged.
    sidecar.failSignal = false;
    t.events.length = 0;
    await t.pipeline.start(id);
    expect(t.settled()).toEqual(['decode:cached', 'transcribe:cached', 'signal:done', 'face:skipped', 'metrics:done', 'localReport:done']);
    expect(t.sessions.get(id).metrics?.pitch).not.toBeNull();
  });

  it('a failed re-measure of a finished report keeps its pauses and pitch: metrics is skipped, not rewritten with nulls', async () => {
    const sidecar = fakeSidecar();
    const t = setup(sidecar);
    const id = t.record();
    await t.pipeline.start(id);
    const before = outputs(t.root, id);
    sidecar.failSignal = true;
    t.events.length = 0;
    await t.pipeline.rerun(id, 'signal');
    expect(t.settled()).toEqual(['decode:cached', 'transcribe:cached', 'signal:failed', 'face:skipped', 'metrics:skipped', 'localReport:skipped']);
    expect(t.sessions.get(id).session.status).toBe('local_ready');
    expect(t.events.some((e) => e.event === 'analysis.localReady')).toBe(false);
    expect(outputs(t.root, id)).toEqual(before);

    sidecar.failSignal = false;
    await t.pipeline.start(id);
    expect(t.sessions.get(id).metrics?.pitch).not.toBeNull();
  });

  it('a stale signal.json left by a failed re-measure never stands in for a good one in the metrics cache', async () => {
    const sidecar = fakeSidecar();
    const t = setup(sidecar);
    const id = t.record();
    sidecar.failTranscribe = true;
    await t.pipeline.start(id); // signal.json is written, transcription fails: the session is failed
    sidecar.failTranscribe = false;
    sidecar.failSignal = true;
    await t.pipeline.rerun(id, 'signal'); // signal fails now, but the earlier signal.json is still on disk
    expect(t.sessions.get(id)).toMatchObject({ session: { status: 'local_ready' }, metrics: { pitch: null } });
    sidecar.failSignal = false;
    t.events.length = 0;
    await t.pipeline.start(id); // writes the same signal.json bytes again
    expect(t.settled()).toEqual(['decode:cached', 'transcribe:cached', 'signal:done', 'face:skipped', 'metrics:done', 'localReport:done']);
    expect(t.sessions.get(id).metrics?.pitch).not.toBeNull();
  });

  it('a finished report stays finished while it is re-run, so a crash mid-re-run cannot downgrade it on the next launch', async () => {
    const sidecar = fakeSidecar();
    const t = setup(sidecar);
    const id = t.record();
    await t.pipeline.start(id);
    sidecar.holdTranscribe = true;
    const job = t.pipeline.rerun(id, 'transcribe');
    await new Promise((r) => setTimeout(r, 20));
    openSessionStore(t.db, t.root); // what the next launch runs first: crash recovery
    expect(t.sessions.get(id).session.status).toBe('local_ready');
    sidecar.release();
    await job;
  });

  it('a thresholds version bump reruns metrics and the report only; decode, transcribe and signal stay cached and are not called', async () => {
    const t = setup();
    const id = t.record();
    await t.pipeline.start(id);
    t.sidecar.calls.length = 0;
    t.events.length = 0;
    const before = THRESHOLDS_VERSION;
    thresholds.bump = 1;
    try {
      await t.pipeline.start(id);
      expect(t.settled()).toEqual(['decode:cached', 'transcribe:cached', 'signal:cached', 'face:skipped', 'metrics:done', 'localReport:done']);
      expect(t.sidecar.calls.filter((op) => op !== 'health')).toEqual([]);
      expect(t.sessions.get(id).metrics?.thresholdsVersion).toBe(before + 1);
    } finally {
      thresholds.bump = 0;
    }
  });

  it('a failed re-run keeps a finished report: the status and the earlier outputs stay, and the failure shows in the stage events', async () => {
    const sidecar = fakeSidecar();
    const t = setup(sidecar);
    const id = t.record();
    await t.pipeline.start(id);
    const before = outputs(t.root, id);
    sidecar.failTranscribe = true;
    t.events.length = 0;
    await t.pipeline.rerun(id, 'transcribe');
    expect(t.settled()).toEqual(['decode:cached', 'transcribe:failed', 'signal:done', 'face:skipped', 'metrics:skipped', 'localReport:skipped']);
    expect(t.events).toContainEqual({
      event: 'analysis.stage',
      payload: { sessionId: id, stage: 'transcribe', status: 'failed', error: 'The model is not downloaded' },
    });
    expect(t.events.some((e) => e.event === 'analysis.localReady')).toBe(false);
    expect(t.sessions.get(id).session.status).toBe('local_ready');
    expect(outputs(t.root, id)).toEqual(before);
    expect(t.sessions.get(id).transcript).toEqual(WORDS);
  });

  it('a cancelled re-run keeps a finished report too', async () => {
    const sidecar = fakeSidecar();
    const t = setup(sidecar);
    const id = t.record();
    await t.pipeline.start(id);
    sidecar.holdTranscribe = true;
    const job = t.pipeline.rerun(id, 'transcribe');
    await new Promise((r) => setTimeout(r, 20));
    t.pipeline.cancel(id);
    sidecar.release();
    await job;
    expect(t.sessions.get(id).session.status).toBe('local_ready');
  });

  it('queues coaching once each run finishes with words to coach, before the local report is announced', async () => {
    const t = setup();
    const id = t.record();
    const coachedWhenAnnounced: number[] = [];
    const push = t.events.push.bind(t.events);
    t.events.push = (e: Emitted) => (e.event === 'analysis.localReady' && coachedWhenAnnounced.push(t.coached.length), push(e));
    await t.pipeline.start(id);
    await t.pipeline.rerun(id, 'metrics');
    expect(t.coached).toEqual([id, id]);
    expect(coachedWhenAnnounced).toEqual([1, 2]);
  });

  it('does not coach a too-short speech, one with no words, or a failed analysis', async () => {
    const short = setup(fakeSidecar(14_999));
    await short.pipeline.start(short.record());
    const silent = setup();
    silent.sidecar.call = async (op: string, args: Record<string, string> = {}) =>
      (op === 'transcribe' ? { words: [] } : fakeSidecar().call(op, args)) as never;
    await silent.pipeline.start(silent.record());
    expect(silent.sessions.get(silent.sessions.list({ limit: 1 })[0].id).session.status).toBe('local_ready');
    const failed = setup();
    failed.sidecar.failTranscribe = true;
    await failed.pipeline.start(failed.record());
    expect([...short.coached, ...silent.coached, ...failed.coached]).toEqual([]);
  });

  it('refuses an unknown session and one still recording', () => {
    const t = setup();
    expect(() => t.pipeline.start('3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).toThrow(/Unknown session/);
    const { sessionId } = t.sessions.create(NEW);
    expect(() => t.pipeline.start(sessionId)).toThrow(/still recording/);
  });
});
