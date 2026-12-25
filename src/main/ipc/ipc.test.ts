import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  commands,
  MAX_CHUNK_BYTES,
  type AppStatus,
  type Command,
  type EventName,
  type Events,
  type SessionBundle,
  type SessionRow,
  type Settings,
} from '@shared/bridge-contract/bridge-contract';
import type { ProgressSummary } from '@core/progress/progress';
import { BLENDSHAPES } from '@core/face-metrics/face-metrics';
import { topicById, topicPool, type Topic } from '@core/topics/topics';
import { createClaudeRunner } from '@main/claude-runner/claude-runner';
import { migrate } from '@main/db/db';
import { createPipeline } from '@main/pipeline/pipeline';
import { createCoach } from '@main/pipeline/stages/coach';
import { openSessionStore } from '@main/session-store/session-store';
import { createSidecarClient, type SidecarClient } from '@main/sidecar-client/sidecar-client';
import { fakeClaude, type FakeClaudeFixture } from '../../../tests/fakes/fake-claude-wrapper';

vi.mock('electron', () => ({ ipcMain: {} }));
const { makeHandlers } = await import('./ipc');

const STATUS: AppStatus = {
  claude: { ok: true, path: '/b/claude' },
  sidecar: { ok: false, reason: 'Not downloaded', uv: { ok: true, path: '/u' }, env: { ok: true }, model: { ok: false, reason: 'Not downloaded' } },
  faceFiles: { ok: true },
  media: { camera: 'not-determined', mic: 'granted' },
};
const UNKNOWN_ID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
/**
 * The fake sidecar's speech (tests/fixtures/dashboards-flag) scored by hand from the anchors: pace 91 wpm → 3.2, fillers 6/min → 3,
 * one hesitation a minute → 8.3, so delivery 5; pitch 1.9 st → 4.6, so voice 5. With good.json's ratings (vocabulary 4, content 6,
 * focus 8, structure 5): (5·25 + 6·20 + 4·15 + 8·15 + 5·15 + 5·10) / 100 = 5.5.
 */
const SCORED = { delivery: 5, voice: 5, overall: 5.5 };

const FAKE_SIDECAR = path.join(__dirname, '../../../tests/fakes/fake-sidecar.mjs');
// The fake claude is a #!/bin/sh script, which Windows can't run without a shell; the tests that need its coaching skip there.
const NO_FAKE_CLAUDE = process.platform === 'win32';
/** What emit was called with, as a union narrowed by event name. */
type Emitted = { [E in EventName]: { event: E; payload: Events[E] } }[EventName];
const log = { info: () => {}, warn: () => {}, error: () => {} };
const sidecars: SidecarClient[] = [];
afterEach(() => sidecars.splice(0).forEach((s) => s.close()));

/**
 * Main's handlers over a real store, pipeline, coach and sidecar client; the sidecar and claude are fake processes
 * (tests/fakes) speaking the real protocols. `claude` picks the fixture the fake claude prints.
 */
const DEFAULT_SETTINGS: Settings = { cameraOn: false, category: 'mix', speechSecs: { 'off-the-cuff': 60, 'deep-research': 60 }, researchSecs: 600 };
const OFF_CUFF = { mode: 'off-the-cuff', topicId: 'general-commute', speechSecs: 60 } as const;
const DEEP = { mode: 'deep-research', topicId: 'concept-stag-hunt', speechSecs: 120, researchSecs: 600 } as const;

function fakeMain({ claude: fixture = 'good', claudeDelayMs = 0, sidecarDelayMs = 0 }: { claude?: FakeClaudeFixture; claudeDelayMs?: number; sidecarDelayMs?: number } = {}) {
  let saved: Settings = DEFAULT_SETTINGS;
  const opened: string[] = [];
  let clock = 0; // one ms per session, so newest-first order is exact
  const db = new Database(':memory:');
  migrate(db);
  const root = mkdtempSync(path.join(tmpdir(), 'coach-ipc-'));
  const events: Emitted[] = [];
  const emit = (event: EventName, payload: Events[EventName]) => void events.push({ event, payload } as Emitted);
  const sidecar = createSidecarClient(
    async () => spawn(process.execPath, [FAKE_SIDECAR], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, FAKE_SIDECAR_DELAY_MS: String(sidecarDelayMs) } }),
    log,
  );
  sidecars.push(sidecar);
  const claude = fakeClaude(root, fixture, claudeDelayMs);
  const coach = createCoach({ db, root, log, emit, claude: createClaudeRunner({ bin: async () => claude.bin, cwd: path.join(root, 'claude-cwd') }) });
  const handlers = makeHandlers({
    getStatus: async () => STATUS,
    setup: { start: async () => {}, cancel: () => {} },
    claudeCode: { install: async () => {}, signIn: async () => {} },
    settings: { get: () => saved, set: (s) => (saved = s) },
    requestMedia: async () => true,
    sessions: openSessionStore(db, root, () => ++clock),
    pipeline: createPipeline({ db, root, sidecar, log, emit, coach }),
    coach,
    openExternal: async (url) => void opened.push(url),
  });
  const ended = (id: string) =>
    vi.waitFor(() => {
      // Analysis events only: coaching starts by itself after localReady and has its own events.
      const last = events.findLast((e) => e.event.startsWith('analysis.') && 'sessionId' in e.payload && e.payload.sessionId === id);
      if (last?.event !== 'analysis.localReady' && !(last?.event === 'analysis.stage' && last.payload.status === 'failed')) throw new Error('still running');
    }, 10_000);
  const create = async (request: object = OFF_CUFF) => ((await handlers['session.create']([request])) as { sessionId: string }).sessionId;
  const recording = (id: string) => [...readFileSync(path.join(root, id, 'recording.webm.part'))];
  /** Waits for the session's `n`th coach.done and answers its payload. */
  const coached = (id: string, n = 1) =>
    vi.waitFor(() => {
      const done = events.flatMap((e) => (e.event === 'coach.done' && e.payload.sessionId === id ? [e.payload] : []));
      if (done.length < n) throw new Error('still coaching');
      return done[n - 1];
    }, 15_000);
  /** A recorded 60 s speech, analysed (the fake sidecar's dashboards-flag transcript). */
  /** `face`: camera on, with these features saved before the recording is finished. */
  const analysed = async (id?: string, face?: object) => {
    id ??= await create();
    await handlers['session.appendChunk'](chunk(id, 0, 1, 2, 3));
    if (face) await handlers['session.saveFace']([{ sessionId: id, face }]);
    await handlers['session.finishRecording']([{ sessionId: id, durationMs: 60_000, t0Epoch: 1 }]);
    await handlers['analysis.start']([{ sessionId: id }]);
    await ended(id);
    return id;
  };
  const get = async (id: string) => (await handlers['session.get']([{ sessionId: id }])) as SessionBundle;
  return { handlers, saved: () => saved, create, recording, events, ended, coached, analysed, get, claude, root, db, opened };
}

const chunk = (sessionId: string, seq: number, ...values: number[]) => [{ sessionId, seq, bytes: new Uint8Array(values).buffer }];

// What a compromised renderer might send: wrong types, extra keys, paths in place of ids, oversize strings, prototype tricks.
const BAD: unknown[] = [
  null, 0, 1, true, 'x', '../../etc/passwd', '/etc/passwd', 'sessions/../../x', [], {}, { cameraOn: 'true' }, { cameraOn: 1 },
  { cameraOn: true, extra: 1 }, { cameraOn: true, claudePath: '/tmp/evil' }, { cameraOn: true, toolPaths: { claude: '/tmp/evil' } },
  JSON.parse('{"cameraOn": true, "__proto__": {"polluted": 1}}'), { cameraOn: '../../etc/passwd' }, 'a'.repeat(1_000_000),
  { sessionId: '../../etc' }, { sessionId: `${UNKNOWN_ID}/../../x` }, { sessionId: UNKNOWN_ID, path: '/etc/passwd' },
  { kind: 'screen' }, { mode: 'off-the-cuff', topicId: 'x', speechSecs: 60, extra: 1 },
];
// One valid request per command, to prove an extra argument is refused even after a good one.
const VALID: Record<Command, unknown> = {
  'app.getStatus': undefined,
  'setup.run': undefined,
  'setup.cancel': undefined,
  'claude.install': undefined,
  'claude.signIn': undefined,
  'settings.get': undefined,
  'settings.set': DEFAULT_SETTINGS,
  'media.requestAccess': { kind: 'microphone' },
  'topics.next': { mode: 'off-the-cuff', category: 'mix' },
  'session.create': OFF_CUFF,
  'session.saveNotes': { sessionId: UNKNOWN_ID, text: 'x' },
  'research.search': { engine: 'wikipedia', topicId: 'concept-stag-hunt' },
  'session.abandon': { sessionId: UNKNOWN_ID },
  'session.appendChunk': chunk(UNKNOWN_ID, 0, 1)[0],
  'session.finishRecording': { sessionId: UNKNOWN_ID, durationMs: 1, t0Epoch: 1 },
  'session.saveFace': { sessionId: UNKNOWN_ID, face: { delegate: 'GPU', baseline: null, frames: [] } },
  'session.list': { limit: 10 },
  'session.delete': { sessionId: UNKNOWN_ID },
  'session.get': { sessionId: UNKNOWN_ID },
  'analysis.start': { sessionId: UNKNOWN_ID },
  'analysis.cancel': { sessionId: UNKNOWN_ID },
  'analysis.rerun': { sessionId: UNKNOWN_ID, fromStage: 'metrics' },
  'coach.run': { sessionId: UNKNOWN_ID },
  'progress.summary': undefined,
};

describe('bridge seam: main handlers called as the renderer calls them', () => {
  it('app.getStatus answers the status shape', async () => {
    expect(await fakeMain().handlers['app.getStatus']([])).toEqual(STATUS);
  });

  it('settings.set saves a valid Settings, and settings.get reads it back', async () => {
    const m = fakeMain();
    const next = { ...DEFAULT_SETTINGS, cameraOn: true, category: 'history', researchSecs: 3600 } as const;
    expect(await m.handlers['settings.set']([next])).toEqual(next);
    expect(await m.handlers['settings.get']([])).toEqual(next);
    for (const bad of [{ researchSecs: 3660 }, { researchSecs: 90 }, { speechSecs: { 'off-the-cuff': 660, 'deep-research': 60 } }, { category: 'tech' }]) {
      await expect(m.handlers['settings.set']([{ ...next, ...bad }])).rejects.toThrow(/Invalid request/);
    }
  });

  it.each(Object.keys(commands) as Command[])('%s rejects every bad shape, path-like value and extra argument', async (command) => {
    const m = fakeMain();
    for (const bad of BAD) await expect(m.handlers[command]([bad])).rejects.toThrow(/Invalid request/);
    await expect(m.handlers[command]([VALID[command], 'x'])).rejects.toThrow(/Invalid request/);
    expect(m.saved()).toEqual(DEFAULT_SETTINGS);
    expect(m.opened).toEqual([]);
  });

  it('session.saveFace takes features only: no landmarks or images, no out-of-range scores, and no more than 30 fps over the longest speech', async () => {
    const m = fakeMain();
    const id = await m.create();
    const features = { yaw: 1, pitch: 2, roll: 3, blendshapes: Object.fromEntries(BLENDSHAPES.map((n) => [n, 0.1])), cx: 0.5, cy: 0.5, size: 0.3 };
    const save = (face: object) => m.handlers['session.saveFace']([{ sessionId: id, face: { delegate: 'GPU', baseline: null, ...face } }]);
    for (const bad of [
      { frames: [{ t: 0, face: { ...features, landmarks: [[0.1, 0.2, 0]] } }] },
      { frames: [{ t: 0, face: features, image: 'data:image/png;base64,AAAA' }] },
      { frames: [{ t: 0, face: { ...features, blendshapes: { ...features.blendshapes, mouthSmileLeft: 2 } } }] },
      { frames: [{ t: 0, face: { ...features, yaw: Number.NaN } }] },
      { frames: Array.from({ length: 30 * 610 + 1 }, (_, i) => ({ t: i, face: null })) },
    ])
      await expect(save(bad)).rejects.toThrow(/Invalid request/);
    await save({ frames: Array.from({ length: 30 * 610 }, (_, i) => ({ t: i, face: i % 2 ? features : null })) });
    expect(existsSync(path.join(m.root, id, 'face-frames.json'))).toBe(true);
  });

  it('session.appendChunk takes chunks strictly in order and refuses repeats, gaps and a late restart', async () => {
    const m = fakeMain();
    const id = await m.create();
    await m.handlers['session.appendChunk'](chunk(id, 0, 1));
    await m.handlers['session.appendChunk'](chunk(id, 1, 2));
    for (const seq of [1, 3, 0]) await expect(m.handlers['session.appendChunk'](chunk(id, seq, 9))).rejects.toThrow(/out of order/);
    await m.handlers['session.appendChunk'](chunk(id, 2, 3));
    expect(m.recording(id)).toEqual([1, 2, 3]);
  });

  it('session.appendChunk must start at 0', async () => {
    const m = fakeMain();
    const id = await m.create();
    await expect(m.handlers['session.appendChunk'](chunk(id, 1, 9))).rejects.toThrow(/out of order/);
    expect(m.recording(id)).toEqual([]);
  });

  it('session.appendChunk accepts 2 MB and refuses one byte more, or anything not an ArrayBuffer', async () => {
    const m = fakeMain();
    const id = await m.create();
    await m.handlers['session.appendChunk']([{ sessionId: id, seq: 0, bytes: new ArrayBuffer(MAX_CHUNK_BYTES) }]);
    for (const bytes of [new ArrayBuffer(MAX_CHUNK_BYTES + 1), 'AAAA', [1, 2], new Uint8Array(4), { byteLength: 1 }]) {
      await expect(m.handlers['session.appendChunk']([{ sessionId: id, seq: 1, bytes }])).rejects.toThrow(/Invalid request/);
    }
    expect(m.recording(id)).toHaveLength(MAX_CHUNK_BYTES);
  });

  it('refuses unknown session ids, and chunks after the recording is finished', async () => {
    const m = fakeMain();
    await expect(m.handlers['session.appendChunk'](chunk(UNKNOWN_ID, 0, 1))).rejects.toThrow(/Unknown session/);
    await expect(m.handlers['session.finishRecording']([{ sessionId: UNKNOWN_ID, durationMs: 1, t0Epoch: 1 }])).rejects.toThrow(/Unknown session/);
    await expect(m.handlers['session.delete']([{ sessionId: UNKNOWN_ID }])).rejects.toThrow(/Unknown session/);

    const id = await m.create();
    await m.handlers['session.finishRecording']([{ sessionId: id, durationMs: 20_000, t0Epoch: 1 }]);
    await expect(m.handlers['session.appendChunk'](chunk(id, 0, 1))).rejects.toThrow(/Unknown session/);
    await expect(m.handlers['session.finishRecording']([{ sessionId: id, durationMs: 1, t0Epoch: 1 }])).rejects.toThrow(/Unknown session/);
    expect(await m.handlers['session.list']([{ limit: 10 }])).toMatchObject([{ id, status: 'recorded', durationMs: 20_000 }]);
  });

  it('analysis.start runs the pipeline through the sidecar process; session.get then has the transcript and the metrics', async () => {
    const m = fakeMain();
    const id = await m.create();
    await m.handlers['session.appendChunk'](chunk(id, 0, 1, 2, 3));
    await m.handlers['session.finishRecording']([{ sessionId: id, durationMs: 60_000, t0Epoch: 1 }]);
    expect(await m.handlers['analysis.start']([{ sessionId: id }])).toBeUndefined(); // answers at once; progress comes as events
    await m.ended(id);

    const bundle = (await m.handlers['session.get']([{ sessionId: id }])) as SessionBundle;
    expect(bundle.session.status).toBe('local_ready');
    expect(bundle.transcript?.[2]).toEqual({ id: 2, text: '[um]', startMs: expect.any(Number), endMs: expect.any(Number) });
    expect(bundle.metrics?.fillers).toMatchObject({ count: 6, band: 'flag' });
    // The fake's signal fixture passed main's validation and reached pauses and pitch.
    expect(bundle.metrics?.pauses?.longCount).toBe(1);
    expect(bundle.metrics?.pitch?.flatStretches).toEqual([{ startMs: 19_080, endMs: 26_180 }]);
    const done = m.events.flatMap((e) => (e.event === 'analysis.stage' && e.payload.status === 'done' ? [e.payload.stage] : []));
    expect(done.sort()).toEqual(['decode', 'localReport', 'metrics', 'signal', 'transcribe']);
  });

  it('analysis.rerun from metrics reuses the sidecar stages', async () => {
    const m = fakeMain();
    const id = await m.create();
    await m.handlers['session.appendChunk'](chunk(id, 0, 1));
    await m.handlers['session.finishRecording']([{ sessionId: id, durationMs: 60_000, t0Epoch: 1 }]);
    await m.handlers['analysis.start']([{ sessionId: id }]);
    await m.ended(id);
    m.events.length = 0;
    await m.handlers['analysis.rerun']([{ sessionId: id, fromStage: 'metrics' }]);
    await m.ended(id);
    const final = m.events.flatMap((e) => (e.event === 'analysis.stage' && !['pending', 'running'].includes(e.payload.status) ? [e.payload.status] : []));
    expect(final).toEqual(['skipped', 'cached', 'cached', 'cached', 'done', 'done']); // face (camera off) settles with decode
  });

  it('session.create takes only a real topic of its mode, whole minutes, and research time only in Deep research; the row keeps them', async () => {
    const m = fakeMain();
    for (const bad of [
      { ...OFF_CUFF, topicId: 'placeholder' },
      { ...OFF_CUFF, topicId: 'concept-stag-hunt' }, // a concept, not an off-the-cuff topic
      { ...DEEP, topicId: 'general-commute' },
      { ...OFF_CUFF, researchSecs: 600 },
      { mode: 'deep-research', topicId: 'concept-stag-hunt', speechSecs: 60 },
      { ...OFF_CUFF, speechSecs: 90 },
      { ...OFF_CUFF, speechSecs: 660 },
      { ...DEEP, researchSecs: 3660 },
    ]) {
      await expect(m.create(bad)).rejects.toThrow(/Invalid request/);
    }
    const deep = await m.create(DEEP);
    const row = m.db.prepare('select mode, topic_id as topicId, research_secs as researchSecs, speech_secs as speechSecs from sessions where id = ?').get(deep);
    expect(row).toEqual({ mode: 'deep-research', topicId: 'concept-stag-hunt', researchSecs: 600, speechSecs: 120 });
    const off = await m.create();
    expect(m.db.prepare('select research_secs from sessions where id = ?').pluck().get(off)).toBeNull();
  });

  it('topics.next skips the topics of exactly the last 40 sessions, whatever their mode', async () => {
    const m = fakeMain();
    const literature = topicPool('off-the-cuff', 'literature').map((t) => t.id);
    const concepts = topicPool('deep-research', 'mix').map((t) => t.id);
    // Oldest first: two literature topics fall outside the window, the other ten and 30 concepts are inside it.
    for (const topicId of literature) await m.create({ ...OFF_CUFF, topicId });
    for (const topicId of concepts.slice(0, 30)) await m.create({ ...DEEP, topicId });
    const picked = new Set<string>();
    for (let i = 0; i < 40; i++) picked.add(((await m.handlers['topics.next']([{ mode: 'off-the-cuff', category: 'literature' }])) as Topic).id);
    expect([...picked].sort()).toEqual(literature.slice(0, 2).sort());
    const concept = (await m.handlers['topics.next']([{ mode: 'deep-research', category: 'literature' }])) as Topic;
    expect(concepts.slice(30)).toContain(concept.id);
  });

  it('session.saveNotes keeps up to 20,000 characters on the session and refuses more, or an unknown session', async () => {
    const m = fakeMain();
    const id = await m.create(DEEP);
    const notes = () => m.db.prepare('select notes from sessions where id = ?').pluck().get(id);
    await m.handlers['session.saveNotes']([{ sessionId: id, text: '- Goodhart' }]);
    expect(notes()).toBe('- Goodhart');
    await m.handlers['session.saveNotes']([{ sessionId: id, text: 'n'.repeat(20_000) }]);
    await expect(m.handlers['session.saveNotes']([{ sessionId: id, text: 'n'.repeat(20_001) }])).rejects.toThrow(/Invalid request/);
    expect(notes()).toBe('n'.repeat(20_000));
    await expect(m.handlers['session.saveNotes']([{ sessionId: UNKNOWN_ID, text: 'x' }])).rejects.toThrow(/Unknown session/);
  });

  it('session.abandon keeps a researched session with notes as abandoned: never analysed, still deletable', async () => {
    const m = fakeMain();
    const id = await m.create(DEEP);
    await m.handlers['session.saveNotes']([{ sessionId: id, text: '- notes' }]);
    await m.handlers['session.abandon']([{ sessionId: id }]);
    expect(await m.handlers['session.list']([{ limit: 10 }])).toMatchObject([{ id, status: 'abandoned' }]);
    await expect(m.handlers['analysis.start']([{ sessionId: id }])).rejects.toThrow(/never recorded/);
    await expect(m.handlers['session.abandon']([{ sessionId: UNKNOWN_ID }])).rejects.toThrow(/Unknown session/);
    await m.handlers['session.delete']([{ sessionId: id }]);
    expect(await m.handlers['session.list']([{ limit: 10 }])).toEqual([]);
  });

  it('research.search opens the fixed search URL for the topic; a URL, an unknown topic or engine is refused and opens nothing', async () => {
    const m = fakeMain();
    await m.handlers['research.search']([{ engine: 'scholar', topicId: 'concept-stag-hunt' }]);
    expect(m.opened).toEqual(['https://scholar.google.com/scholar?q=The%20stag%20hunt']);
    for (const bad of [
      { engine: 'scholar', topicId: 'concept-stag-hunt', url: 'https://evil.example' },
      { engine: 'scholar', topicId: 'https://evil.example' },
      { engine: 'google', topicId: 'concept-stag-hunt' },
    ]) {
      await expect(m.handlers['research.search']([bad])).rejects.toThrow(/Invalid request/);
    }
    expect(m.opened).toHaveLength(1);
  });

  it('analysis.start and session.get refuse an unknown session', async () => {
    const m = fakeMain();
    await expect(m.handlers['analysis.start']([{ sessionId: UNKNOWN_ID }])).rejects.toThrow(/Unknown session/);
    await expect(m.handlers['session.get']([{ sessionId: UNKNOWN_ID }])).rejects.toThrow(/Unknown session/);
  });
});

describe('bridge seam: retry and progress', () => {
  const FACE = JSON.parse(readFileSync(path.join(__dirname, '../../../tests/fixtures/clean-good/face-frames.json'), 'utf8'));
  const rows = (m: ReturnType<typeof fakeMain>) => m.handlers['session.list']([{ limit: 10 }]) as Promise<SessionRow[]>;

  it('session.create with retryOf numbers attempts along the chain; a retry must be of a known session, the same topic and the same mode', async () => {
    const m = fakeMain();
    const first = await m.create();
    const retry = async (retryOf: string, request: object = OFF_CUFF) =>
      (await m.handlers['session.create']([{ ...request, retryOf }])) as { sessionId: string; attempt: number };
    const second = await retry(first);
    const third = await retry(second.sessionId);
    expect([second.attempt, third.attempt]).toEqual([2, 3]);
    expect((await m.get(third.sessionId)).session).toMatchObject({ attempt: 3, retryOf: second.sessionId });
    // Retrying attempt 1 again is the chain's 4th attempt, still compared with the one it retried.
    const fourth = await retry(first);
    expect((await m.get(fourth.sessionId)).session).toMatchObject({ attempt: 4, retryOf: first });
    // With the first attempt deleted, the chain is what is left: its next is one past the highest.
    await m.handlers['session.delete']([{ sessionId: first }]);
    expect((await retry(second.sessionId)).attempt).toBe(4);
    await m.create(); // a new spin that lands on the same topic starts again at 1
    expect((await rows(m))[0]).toMatchObject({ attempt: 1, retryOf: null });
    const deep = await m.create(DEEP);
    expect((await retry(deep, DEEP)).attempt).toBe(2);

    const otherTopic = topicPool('off-the-cuff', 'mix').find((t) => t.id !== OFF_CUFF.topicId)!.id;
    await expect(retry(second.sessionId, { ...OFF_CUFF, topicId: otherTopic })).rejects.toThrow(/same topic/);
    await expect(retry(deep)).rejects.toThrow(/same topic/); // an off-the-cuff retry of a Deep research session
    await expect(retry(UNKNOWN_ID)).rejects.toThrow(/Unknown session/);
    await expect(retry('../../etc')).rejects.toThrow(/Invalid request/);
    expect(await rows(m)).toHaveLength(7); // nothing refused was made (8 made, 1 deleted)
  });

  it.skipIf(NO_FAKE_CLAUDE)('progress.summary: the report’s numbers and next focus are kept on the row and come back as trends, streak and Work on next', async () => {
    const m = fakeMain();
    const voice = await m.analysed();
    const camera = await m.analysed(undefined, FACE);
    // Analysed like any speech: decoded as 4 s, so its report's one fix and next focus are too_short (it never counts).
    const tooShort = await m.create();
    await m.handlers['session.appendChunk'](chunk(tooShort, 0, ...Buffer.from('too-short')));
    await m.handlers['session.finishRecording']([{ sessionId: tooShort, durationMs: 4_000, t0Epoch: 1 }]);
    await m.handlers['analysis.start']([{ sessionId: tooShort }]);
    await m.ended(tooShort);
    expect((await m.get(tooShort)).session).toMatchObject({ status: 'too_short', nextFocus: 'too_short' });
    const [a, b] = [(await m.get(voice)).metrics!, (await m.get(camera)).metrics!];
    expect(b.face?.eyeContactPct).toEqual(expect.any(Number));

    await Promise.all([m.coached(voice), m.coached(camera)]); // so the scores below are final
    const summary = (await m.handlers['progress.summary']([])) as ProgressSummary;
    expect(summary).toMatchObject({
      streak: 1,
      trends: {
        sessions: 2,
        wpm: [a.pace.wpm, b.pace.wpm],
        fillersPerMin: [a.fillers.perMin, b.fillers.perMin],
        pitchSdSt: [a.pitch!.sdSt, b.pitch!.sdSt],
        eyeContactPct: [b.face!.eyeContactPct], // the voice-only speech has none
      },
      workOnNext: { key: 'hesitation', count: 2, of: 2 }, // the too-short one is not a focus
    });
    expect((await rows(m)).map((r) => r.nextFocus)).toEqual(['too_short', 'hesitation', 'hesitation']);
    // Calculated from the dashboards-flag metrics (91 wpm, 6 fillers/min, pitch 1.9 st) plus good.json's ratings (4, 6, 8, 5).
    const scores = { scoringVersion: 1, delivery: SCORED.delivery, voice: SCORED.voice, vocabulary: 4, content: 6, focus: 8, structure: 5, overall: SCORED.overall };
    expect(JSON.parse(m.db.prepare('select scores_json from sessions where id = ?').pluck().get(voice) as string)).toEqual(scores);
    expect(summary.trends.scores).toMatchObject({ overall: [SCORED.overall, expect.any(Number)], vocabulary: [4, 4] });
    expect((await rows(m)).map((r) => r.overall)).toEqual([null, expect.any(Number), SCORED.overall]); // too short: no score

    // Scored before scores out of 10 (the old 1–5 shape): scored again from its files the next time History reads the rows.
    m.db.prepare('update sessions set scores_json = ? where id = ?').run(JSON.stringify({ clarity: 1, delivery: 2 }), voice);
    expect((await rows(m)).map((r) => r.overall)).toEqual([null, expect.any(Number), SCORED.overall]);
    expect(JSON.parse(m.db.prepare('select scores_json from sessions where id = ?').pluck().get(voice) as string)).toEqual(scores);

    await m.handlers['session.delete']([{ sessionId: camera }]);
    expect(((await m.handlers['progress.summary']([])) as ProgressSummary).trends).toMatchObject({ sessions: 1, eyeContactPct: [] });
  });

  it('session.delete mid-analysis removes the row, its stage runs and the folder, and the cancelled job brings none of them back', async () => {
    const m = fakeMain({ sidecarDelayMs: 300 });
    m.db.pragma('foreign_keys = ON'); // as openDb has it
    const kept = await m.analysed();
    const id = await m.create();
    await m.handlers['session.appendChunk'](chunk(id, 0, 1, 2, 3));
    await m.handlers['session.finishRecording']([{ sessionId: id, durationMs: 60_000, t0Epoch: 1 }]);
    await m.handlers['analysis.start']([{ sessionId: id }]);
    await vi.waitFor(() => {
      if (!m.events.some((e) => e.event === 'analysis.stage' && e.payload.sessionId === id && e.payload.stage === 'transcribe' && e.payload.status === 'running'))
        throw new Error('not transcribing yet');
    }, 10_000);
    await m.handlers['session.delete']([{ sessionId: id }]);
    const gone = () => {
      expect(existsSync(path.join(m.root, id))).toBe(false);
      expect(m.db.prepare('select count(*) from sessions where id = ?').pluck().get(id)).toBe(0);
      expect(m.db.prepare('select count(*) from stage_runs where session_id = ?').pluck().get(id)).toBe(0);
    };
    gone();
    await new Promise((r) => setTimeout(r, 600)); // past the sidecar's answer
    gone();
    expect((await rows(m)).map((r) => r.id)).toEqual([kept]);
    expect(existsSync(path.join(m.root, kept))).toBe(true);
    expect(m.events.some((e) => e.event === 'analysis.localReady' && e.payload.sessionId === id)).toBe(false);
  });
});

describe.skipIf(NO_FAKE_CLAUDE)('bridge seam: coaching through the fake claude (tests/fixtures/claude)', () => {
  const localFiles = (m: ReturnType<typeof fakeMain>, id: string) =>
    ['transcript.json', 'metrics.json', 'local-report.json'].map((f) => readFileSync(path.join(m.root, id, f), 'utf8'));

  it('good: coaching follows the local report by itself; session.get has the feedback and exactly the text claude was given', async () => {
    const m = fakeMain({ claude: 'good', claudeDelayMs: 400 });
    const id = await m.analysed();
    expect(await m.coached(id)).toEqual({ sessionId: id, outcome: 'ok' });
    const bundle = await m.get(id);
    expect(bundle).toMatchObject({ session: { status: 'local_ready' }, coaching: false, coach: { outcome: 'ok' } });
    const [run] = m.claude.runs();
    expect(bundle.claudeInput).toBe(run.args?.[1]);
    expect(JSON.parse(bundle.claudeInput!)).toMatchObject({ promptVersion: 'coach-v2', contextFillerCandidateIds: [0] });
    // The wall-clock wait of the only run so far: at least the fake's 400 ms, never good.json's own duration_ms (14 210).
    expect(bundle.coachTypicalMs).toBeGreaterThanOrEqual(400);
    expect(bundle.coachTypicalMs).toBeLessThan(5_000);
    if (bundle.coach?.outcome !== 'ok') throw new Error('not ok');
    expect(bundle.coach.feedback).toMatchObject({ strength: { title: 'A clear opening claim' }, contextFillerIds: [0], rewrite: { original: 'That is my point.' } });
    expect(bundle.coach.feedback.fixes).toHaveLength(2);
  });

  it('wrong quote: items whose word ids or words are not in the transcript are dropped; the rest is kept', async () => {
    const m = fakeMain({ claude: 'wrong-quote' });
    const id = await m.analysed();
    expect((await m.coached(id)).outcome).toBe('ok');
    const { coach } = await m.get(id);
    if (coach?.outcome !== 'ok') throw new Error('not ok');
    expect(coach.feedback.strength).toBeNull(); // the report shows the local strength instead
    expect(coach.feedback.fixes.map((f) => f.key)).toEqual(['weak_close']);
    expect(coach.feedback.vocabulary).toEqual([]);
    expect(coach.feedback.contextFillerIds).toEqual([0]);
    expect(coach.feedback.rewrite).not.toBeNull();
  });

  it('the loader’s estimate is the median of the last 5 successful coaching runs, 20 s before any', async () => {
    const m = fakeMain({ claude: 'limit' });
    const id = await m.analysed();
    await m.coached(id);
    expect((await m.get(id)).coachTypicalMs).toBe(20_000); // a limit is not a successful run
    const run = m.db.prepare("insert into stage_runs (session_id, stage, status, started_at, finished_at) values (?, 'coach', ?, ?, ?)");
    const ids = await Promise.all([1, 2, 3, 4, 5, 6, 7].map(() => m.create()));
    // Oldest first: the 90 s run falls out of the last five (all six would give 11 s); the newer failed 100 s run never counts (it would give 12 s).
    [90_000, 8_000, 30_000, 12_000, 10_000, 9_000].forEach((ms, i) => run.run(ids[i], 'done', (i + 1) * 1e6 - ms, (i + 1) * 1e6));
    run.run(ids[6], 'failed', 7e6 - 100_000, 7e6);
    expect((await m.get(id)).coachTypicalMs).toBe(10_000); // 8, 9, 10, 12, 30
  });

  it.each([
    ['missing-rating', 'error', /not in the expected shape/],
    ['out-of-range', 'error', /not in the expected shape/],
    ['malformed', 'error', /could not be read|code 1/],
    ['limit', 'limit', /5-hour limit reached/],
    ['auth', 'auth', /Please run \/login/],
    ['logged-out', 'auth', /isn’t signed in/],
  ] as const)('%s: outcome %s with the reason; the local report, metrics and status are untouched', async (fixture, outcome, message) => {
    const m = fakeMain({ claude: fixture });
    const id = await m.analysed();
    const before = localFiles(m, id);
    expect(await m.coached(id)).toEqual({ sessionId: id, outcome, message: expect.stringMatching(message) });
    expect(await m.get(id)).toMatchObject({ session: { status: 'local_ready' }, coach: { outcome, message: expect.stringMatching(message) } });
    expect(localFiles(m, id)).toEqual(before);
    expect(JSON.parse(m.db.prepare('select scores_json from sessions where id = ?').pluck().get(id) as string)).not.toHaveProperty('overall'); // needs Claude
  });

  it('a failed re-run keeps the last good coaching (a coach-v1 speech re-run into a limit): the failure is said, the feedback stays', async () => {
    const m = fakeMain({ claude: 'limit' });
    const id = await m.analysed();
    await m.coached(id);
    // As a speech coached before coach-v2 left it: a good answer, under another payload key.
    const v1 = JSON.parse(readFileSync(path.join(__dirname, '../../../tests/fixtures/claude/good.json'), 'utf8')).stdout.structured_output;
    delete v1.ratings;
    writeFileSync(path.join(m.root, id, 'feedback.json'), JSON.stringify({ outcome: 'ok', feedback: v1 }));
    writeFileSync(path.join(m.root, id, 'coach.key'), 'a coach-v1 key');
    await m.handlers['coach.run']([{ sessionId: id }]);
    expect(await m.coached(id, 2)).toMatchObject({ outcome: 'limit' });
    expect(m.claude.runs()).toHaveLength(2);
    const { coach } = await m.get(id);
    expect(coach).toMatchObject({ outcome: 'limit', message: expect.stringMatching(/limit reached/), feedback: { strength: { title: 'A clear opening claim' } } });
    // And a second failure still carries it.
    await m.handlers['coach.run']([{ sessionId: id }]);
    await m.coached(id, 3);
    expect((await m.get(id)).coach).toMatchObject({ outcome: 'limit', feedback: { strength: { title: 'A clear opening claim' } } });
  });

  it('never retries by itself: re-analysing the same payload after a limit does not call claude; Re-run coaching does', async () => {
    const m = fakeMain({ claude: 'limit' });
    const id = await m.analysed();
    await m.coached(id);
    await m.handlers['analysis.rerun']([{ sessionId: id, fromStage: 'metrics' }]);
    expect(await m.coached(id, 2)).toMatchObject({ outcome: 'limit' }); // the stored outcome, shown again
    await new Promise((r) => setTimeout(r, 200));
    expect(m.claude.runs()).toHaveLength(1);

    await m.handlers['coach.run']([{ sessionId: id }]);
    expect(await m.coached(id, 3)).toMatchObject({ outcome: 'limit' });
    expect(m.claude.runs()).toHaveLength(2);
  });

  it('the same payload is never coached twice, even when asked; a new payload is', async () => {
    const m = fakeMain({ claude: 'good' });
    const id = await m.analysed();
    await m.coached(id);
    await m.handlers['coach.run']([{ sessionId: id }]);
    await m.handlers['analysis.rerun']([{ sessionId: id, fromStage: 'metrics' }]);
    expect(await m.coached(id, 3)).toMatchObject({ outcome: 'ok' });
    expect(m.claude.runs()).toHaveLength(1);

    // A changed transcript makes new metrics, a new local report and so a new payload.
    const file = path.join(m.root, id, 'transcript.json');
    const t = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ words: t.words.slice(0, -1) }));
    await m.handlers['analysis.rerun']([{ sessionId: id, fromStage: 'metrics' }]);
    await m.coached(id, 4);
    expect(m.claude.runs()).toHaveLength(2);
  });

  it('runs one claude at a time: a second session waits for the first, and says it is coaching meanwhile', async () => {
    const m = fakeMain({ claude: 'good', claudeDelayMs: 400 });
    const [a, b] = await Promise.all([m.analysed(), m.analysed()]);
    expect((await m.get(b)).coaching).toBe(true);
    await Promise.all([m.coached(a), m.coached(b)]);
    const [first, second] = m.claude.runs().map((r) => r.start!);
    const ends = m.claude.log().flatMap((e) => (e.end ? [e.end] : []));
    expect(ends).toHaveLength(2);
    expect(second).toBeGreaterThanOrEqual(Math.min(...ends));
    expect(first).toBeLessThan(second);
  });

  it('Deep research notes are never sent to Claude', async () => {
    const m = fakeMain({ claude: 'good' });
    const id = await m.create(DEEP);
    await m.handlers['session.saveNotes']([{ sessionId: id, text: 'SECRET-NOTE Goodhart' }]);
    await m.analysed(id);
    await m.coached(id);
    expect(m.claude.runs()[0].args?.join(' ')).not.toContain('SECRET-NOTE');
    expect(JSON.parse((await m.get(id)).claudeInput!)).toMatchObject({ topic: { text: topicById('concept-stag-hunt')!.text } });
  });

  it('coach.run refuses a session with no report to coach', async () => {
    const m = fakeMain();
    await expect(m.handlers['coach.run']([{ sessionId: UNKNOWN_ID }])).rejects.toThrow(/Unknown session/);
    const id = await m.create();
    await expect(m.handlers['coach.run']([{ sessionId: id }])).rejects.toThrow(/no report to coach/);
    expect(m.claude.runs()).toHaveLength(0);
  });
});
