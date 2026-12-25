import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSidecarClient, sidecarStatus, type SidecarProcess } from './sidecar-client';

const MODEL = { ok: true, path: 'nyralabs/CrisperWhisper2.0_medium' };
const ENV = { ok: true, path: '/u/sidecar-env' };

describe('sidecarStatus', () => {
  it('is ok with the paths when uv, the environment and the model are there', () => {
    expect(sidecarStatus('/opt/homebrew/bin/uv', ENV, MODEL)).toEqual({ ok: true, uv: { ok: true, path: '/opt/homebrew/bin/uv' }, env: ENV, model: MODEL });
  });
  it('says how to install uv when it is missing', () => {
    const s = sidecarStatus(null, ENV, MODEL);
    expect(s.ok).toBe(false);
    expect(s.uv).toEqual({ ok: false, reason: 'uv not found. Install with: brew install uv' });
    expect(s.reason).toBe('uv not found. Install with: brew install uv');
  });
  it('names every missing piece', () => {
    expect(sidecarStatus(null, { ok: false, reason: 'Not set up.' }, { ok: false, reason: 'Not downloaded.' }).reason).toBe(
      'uv not found. Install with: brew install uv Not set up. Not downloaded.',
    );
  });
});

/** A child process double: we write its stdout and read what the client sent on its stdin. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kills: [] as string[],
    kill(signal: NodeJS.Signals) {
      child.kills.push(signal);
      return true;
    },
    exit(code: number | null, signal: NodeJS.Signals | null = null) {
      child.exitCode = code;
      child.signalCode = signal;
      child.emit('exit', code, signal);
    },
    sent: [] as { id: number; op: string; args: unknown }[],
    reply(line: object | string) {
      child.stdout.write(typeof line === 'string' ? line : `${JSON.stringify(line)}\n`);
    },
  });
  child.stdin.on('data', (d: Buffer) => d.toString().split('\n').filter(Boolean).forEach((l) => child.sent.push(JSON.parse(l))));
  return child;
}
type FakeChild = ReturnType<typeof fakeChild>;
const tick = () => new Promise((r) => setImmediate(r));
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function setup() {
  const children: FakeChild[] = [];
  const client = createSidecarClient(async () => {
    const c = fakeChild();
    children.push(c);
    return c as unknown as SidecarProcess;
  }, log);
  return { client, children };
}

afterEach(() => vi.useRealTimers());

describe('createSidecarClient: JSON lines over stdio', () => {
  it('starts lazily, once, however many calls arrive together', async () => {
    const { client, children } = setup();
    expect(children).toHaveLength(0);
    const a = client.call('health');
    const b = client.call('health');
    await tick();
    expect(children).toHaveLength(1);
    children[0].sent.forEach((r) => children[0].reply({ id: r.id, ok: true, result: r.id }));
    expect(await Promise.all([a, b])).toEqual([children[0].sent[0].id, children[0].sent[1].id]);
  });

  it('matches replies by id, in any order, across split and joined chunks', async () => {
    const { client, children } = setup();
    const a = client.call('decode', { input: 'a' });
    const b = client.call('transcribe', { input: 'b' });
    await tick();
    const [ra, rb] = children[0].sent;
    expect(ra).toMatchObject({ op: 'decode', args: { input: 'a' } });
    const both = `${JSON.stringify({ id: rb.id, ok: true, result: 'B' })}\n${JSON.stringify({ id: ra.id, ok: true, result: 'A' })}\n`;
    children[0].reply(both.slice(0, 10));
    children[0].reply(both.slice(10));
    expect(await Promise.all([a, b])).toEqual(['A', 'B']);
  });

  it('rejects with the sidecar error text, and skips a stray non-JSON line', async () => {
    const { client, children } = setup();
    const p = client.call('decode', {});
    await tick();
    children[0].reply('Some library printed this\n');
    children[0].reply({ id: children[0].sent[0].id, ok: false, error: 'The recording is empty.' });
    await expect(p).rejects.toThrow('The recording is empty.');
  });

  it('fails pending calls when the sidecar exits, and starts a fresh one for the next call', async () => {
    const { client, children } = setup();
    const p = client.call('transcribe', {});
    await tick();
    children[0].exit(1);
    await expect(p).rejects.toThrow(/exited/);
    const q = client.call('health');
    await tick();
    expect(children).toHaveLength(2);
    children[1].reply({ id: children[1].sent[0].id, ok: true, result: 'up' });
    expect(await q).toBe('up');
  });

  it('a cancelled call rejects at once, drops its late reply, and stops the busy sidecar: SIGTERM, then SIGKILL after 3 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { client, children } = setup();
    const abort = new AbortController();
    const p = client.call('transcribe', {}, abort.signal);
    await tick();
    abort.abort();
    await expect(p).rejects.toThrow('Cancelled');
    expect(children[0].kills).toEqual(['SIGTERM']);
    children[0].reply({ id: children[0].sent[0].id, ok: true, result: 'late' }); // ignored, no throw
    vi.advanceTimersByTime(2_999);
    expect(children[0].kills).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(1);
    expect(children[0].kills).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('does not SIGKILL a sidecar that exited after SIGTERM', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { client, children } = setup();
    const abort = new AbortController();
    const p = client.call('transcribe', {}, abort.signal);
    await tick();
    abort.abort();
    await expect(p).rejects.toThrow('Cancelled');
    children[0].exit(null, 'SIGTERM');
    vi.advanceTimersByTime(3_000);
    expect(children[0].kills).toEqual(['SIGTERM']);
  });

  it('a stopped sidecar exiting late does not fail calls already on the fresh one', async () => {
    const { client, children } = setup();
    const abort = new AbortController();
    const p = client.call('transcribe', {}, abort.signal);
    await tick();
    abort.abort();
    await expect(p).rejects.toThrow('Cancelled');
    const q = client.call('health');
    await tick();
    expect(children).toHaveLength(2);
    children[0].exit(null, 'SIGTERM');
    children[1].reply({ id: children[1].sent[0].id, ok: true, result: 'fresh' });
    expect(await q).toBe('fresh');
  });

  it('an already-aborted call never reaches the sidecar', async () => {
    const { client, children } = setup();
    await expect(client.call('health', {}, AbortSignal.abort())).rejects.toThrow('Cancelled');
    expect(children).toHaveLength(0);
  });

  it('close() ends stdin, so the sidecar exits on its own', async () => {
    const { client, children } = setup();
    void client.call('health');
    await tick();
    const ended = new Promise((r) => children[0].stdin.on('finish', r));
    client.close();
    await ended; // times out if stdin stays open
  });
});
