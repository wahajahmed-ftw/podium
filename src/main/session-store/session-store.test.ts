import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate } from '@main/db/db';
import { openSessionStore, sessionDir } from './session-store';

const NEW = { mode: 'off-the-cuff', topicId: 'placeholder', speechSecs: 60 } as const;
const DEEP = { mode: 'deep-research', topicId: 'concept-stag-hunt', speechSecs: 60, researchSecs: 600 } as const;
const bytes = (...values: number[]) => new Uint8Array(values).buffer;

function setup() {
  const db = new Database(':memory:');
  migrate(db);
  const root = mkdtempSync(path.join(tmpdir(), 'coach-sessions-'));
  let clock = 1_000;
  const open = () => openSessionStore(db, root, () => (clock += 1_000));
  return { db, root, open, store: open() };
}

describe('sessionDir', () => {
  it('builds the folder from a session id', () => {
    expect(sessionDir('/data/sessions', '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).toBe(path.join('/data/sessions', '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e'));
  });
  it('refuses anything that is not a uuid, so no id can point outside the sessions folder', () => {
    for (const id of ['', '..', '../../etc', 'a/b', '/etc/passwd', '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e/../../x', '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e\0']) {
      expect(() => sessionDir('/data/sessions', id)).toThrow();
    }
  });
});

describe('session store', () => {
  it('finishing renames the part file and flags a speech under 15 s as too short', () => {
    const { store, root } = setup();
    const short = store.create(NEW).sessionId;
    store.appendChunk({ sessionId: short, seq: 0, bytes: bytes(1, 2) });
    store.appendChunk({ sessionId: short, seq: 1, bytes: bytes(3) });
    store.finish({ sessionId: short, durationMs: 14_999, t0Epoch: 1 });
    const enough = store.create(NEW).sessionId;
    store.finish({ sessionId: enough, durationMs: 15_000, t0Epoch: 1 });

    expect([...readFileSync(path.join(root, short, 'recording.webm'))]).toEqual([1, 2, 3]);
    expect(existsSync(path.join(root, short, 'recording.webm.part'))).toBe(false);
    const rows = store.list({ limit: 10 });
    expect(rows.find((r) => r.id === short)).toMatchObject({ status: 'too_short', durationMs: 14_999 });
    expect(rows.find((r) => r.id === enough)).toMatchObject({ status: 'recorded', durationMs: 15_000 });
  });

  it('keeps t0Epoch with the recording, and takes camera features only while the speech is still recording', () => {
    const { store, root } = setup();
    const id = store.create(NEW).sessionId;
    const face = { delegate: 'CPU' as const, baseline: null, frames: [{ t: 0, face: null }] };
    store.saveFace({ sessionId: id, face });
    store.finish({ sessionId: id, durationMs: 20_000, t0Epoch: 1_763_400_000_123 });
    expect(JSON.parse(readFileSync(path.join(root, id, 'recording.json'), 'utf8'))).toEqual({ t0Epoch: 1_763_400_000_123 });
    expect(JSON.parse(readFileSync(path.join(root, id, 'face-frames.json'), 'utf8'))).toEqual(face);
    // A finished speech's analysis inputs never change underneath it.
    expect(() => store.saveFace({ sessionId: id, face: { ...face, delegate: 'GPU' } })).toThrow(/not recording/);
    expect(JSON.parse(readFileSync(path.join(root, id, 'face-frames.json'), 'utf8')).delegate).toBe('CPU');
  });

  it('lists newest first, pages with `before`, and honours the limit', () => {
    const { store } = setup();
    const ids = [1, 2, 3].map(() => store.create(NEW).sessionId); // created at 2000, 3000, 4000
    expect(store.list({ limit: 10 }).map((r) => r.id)).toEqual(ids.toReversed());
    expect(store.list({ limit: 1 }).map((r) => r.id)).toEqual([ids[2]]);
    expect(store.list({ limit: 10, before: 4_000 }).map((r) => r.id)).toEqual([ids[1], ids[0]]);
  });

  it('deleting removes the row and the folder, and only that session', () => {
    const { store, root } = setup();
    const gone = store.create(NEW).sessionId;
    const kept = store.create(NEW).sessionId;
    store.remove(gone);
    expect(existsSync(path.join(root, gone))).toBe(false);
    expect(existsSync(path.join(root, kept))).toBe(true);
    expect(store.list({ limit: 10 }).map((r) => r.id)).toEqual([kept]);
    expect(() => store.remove(gone)).toThrow(/Unknown session/);
  });

  it('after the app dies mid-recording, reopening keeps the audio up to the last chunk and closes the session', () => {
    const { store, open, root } = setup();
    const id = store.create(NEW).sessionId;
    store.appendChunk({ sessionId: id, seq: 0, bytes: bytes(7, 8) });

    const reopened = open(); // the old store is gone with the process; nothing called finish
    expect([...readFileSync(path.join(root, id, 'recording.webm'))]).toEqual([7, 8]);
    expect(reopened.list({ limit: 10 })[0]).toMatchObject({ id, status: 'recorded', durationMs: null });
    expect(() => reopened.appendChunk({ sessionId: id, seq: 1, bytes: bytes(9) })).toThrow(/Unknown session/);
  });

  it('after a crash, a session whose part file is empty or missing is deleted, row and folder', () => {
    const { store, open, root } = setup();
    const empty = store.create(NEW).sessionId; // no chunk ever arrived
    const missing = store.create(NEW).sessionId;
    rmSync(path.join(root, missing, 'recording.webm.part'));
    const kept = store.create(NEW).sessionId;
    store.appendChunk({ sessionId: kept, seq: 0, bytes: bytes(1) });

    const reopened = open();
    expect(reopened.list({ limit: 10 }).map((r) => r.id)).toEqual([kept]);
    expect(existsSync(path.join(root, empty))).toBe(false);
    expect(existsSync(path.join(root, missing))).toBe(false);
  });

  it('after a crash during research, a session with notes is kept as abandoned with its notes; one without notes is deleted', () => {
    const { store, open, root, db } = setup();
    const researched = store.create(DEEP).sessionId;
    store.saveNotes({ sessionId: researched, text: '- an hour of notes' });
    const blank = store.create(DEEP).sessionId;
    store.saveNotes({ sessionId: blank, text: '' });

    const reopened = open();
    expect(reopened.list({ limit: 10 })).toMatchObject([{ id: researched, status: 'abandoned' }]);
    expect(db.prepare('select notes from sessions where id = ?').pluck().get(researched)).toBe('- an hour of notes');
    expect(existsSync(path.join(root, blank))).toBe(false);
    expect(existsSync(path.join(root, researched, 'recording.webm.part'))).toBe(false);
  });

  it('abandon: keeps a session with notes as abandoned, deletes one without, and refuses one taking chunks or already finished', () => {
    const { store, root } = setup();
    const withNotes = store.create(DEEP).sessionId;
    store.saveNotes({ sessionId: withNotes, text: 'kept' });
    store.abandon(withNotes);
    const without = store.create(DEEP).sessionId;
    store.abandon(without);
    expect(store.list({ limit: 10 })).toMatchObject([{ id: withNotes, status: 'abandoned' }]);
    expect(existsSync(path.join(root, without))).toBe(false);
    expect(() => store.appendChunk({ sessionId: withNotes, seq: 0, bytes: bytes(1) })).toThrow(/not recording/);

    const speaking = store.create(DEEP).sessionId;
    store.appendChunk({ sessionId: speaking, seq: 0, bytes: bytes(1) });
    expect(() => store.abandon(speaking)).toThrow(/already recording/);
    const finished = store.create(NEW).sessionId;
    store.finish({ sessionId: finished, durationMs: 20_000, t0Epoch: 1 });
    for (const id of [finished, withNotes]) expect(() => store.abandon(id)).toThrow(/not an unrecorded session/);
    expect(store.list({ limit: 10 }).map((r) => r.status).sort()).toEqual(['abandoned', 'recorded', 'recording']);
  });

  it('abandon: whitespace-only notes count as no notes, so the session is deleted', () => {
    const { store, root } = setup();
    const id = store.create(DEEP).sessionId;
    store.saveNotes({ sessionId: id, text: ' \n\t ' });
    store.abandon(id);
    expect(store.list({ limit: 10 })).toEqual([]);
    expect(existsSync(path.join(root, id))).toBe(false);
  });

  it('after a crash mid-analysis, the session is back to recorded so it can be analysed again', () => {
    const { store, open, db } = setup();
    const id = store.create(NEW).sessionId;
    store.finish({ sessionId: id, durationMs: 60_000, t0Epoch: 1 });
    db.prepare("update sessions set status = 'analysing' where id = ?").run(id);
    expect(open().list({ limit: 1 })[0]).toMatchObject({ id, status: 'recorded' });
  });

  it('get returns the row with the transcript and metrics once they exist, and refuses an unknown id', () => {
    const { store, root } = setup();
    const id = store.create(NEW).sessionId;
    store.finish({ sessionId: id, durationMs: 60_000, t0Epoch: 1 });
    expect(store.get(id)).toMatchObject({ session: { id, status: 'recorded' }, transcript: null, metrics: null });
    const words = [{ id: 0, text: 'Hi', startMs: 0, endMs: 300 }];
    writeFileSync(path.join(root, id, 'transcript.json'), JSON.stringify({ words }));
    writeFileSync(path.join(root, id, 'metrics.json'), JSON.stringify({ durationMs: 60_000 }));
    expect(store.get(id)).toMatchObject({ transcript: words, metrics: { durationMs: 60_000 } });
    expect(() => store.get('3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).toThrow(/Unknown session/);
  });
});
