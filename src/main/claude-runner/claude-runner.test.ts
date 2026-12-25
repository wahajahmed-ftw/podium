import { existsSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClaude, type FakeClaudeFixture } from '../../../tests/fakes/fake-claude-wrapper';
import { authCheck, classify, claudeEnv, claudeStatus, createClaudeRunner, resolveBinary, spawnText } from './claude-runner';

const auth = (fields: object) => JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', email: 'x@y.z', ...fields });

describe('claudeEnv', () => {
  it('keeps only HOME, USER, PATH, LANG and TMPDIR', () => {
    const env = claudeEnv({
      HOME: '/Users/w', USER: 'w', PATH: '/usr/bin', LANG: 'en_US.UTF-8', TMPDIR: '/tmp/x',
      ANTHROPIC_API_KEY: 'sk-1', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'http://evil', ANTHROPIC_MODEL: 'm',
      CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', NODE_OPTIONS: '--inspect', SHELL: '/bin/zsh',
    });
    expect(env).toEqual({ HOME: '/Users/w', USER: 'w', PATH: '/usr/bin', LANG: 'en_US.UTF-8', TMPDIR: '/tmp/x' });
  });
  it('on Windows also keeps the profile, temp and system dirs a Windows program needs, and still drops every key and provider', () => {
    const windows = { USERPROFILE: 'C:\\Users\\w', APPDATA: 'a', LOCALAPPDATA: 'l', SystemRoot: 'C:\\Windows', TEMP: 't', TMP: 't', PATHEXT: '.EXE' };
    const env = claudeEnv({ ...windows, PATH: 'C:\\bin', ANTHROPIC_API_KEY: 'sk-1', CLAUDE_CODE_USE_BEDROCK: '1', NODE_OPTIONS: '--inspect' }, 'win32');
    expect(env).toEqual({ ...windows, PATH: 'C:\\bin' });
    expect(claudeEnv(windows, 'darwin')).toEqual({});
  });
});

describe('authCheck', () => {
  it.each(['pro', 'max', 'team', 'enterprise'])('is ok for a claude.ai login on the %s plan', (plan) => {
    expect(authCheck(auth({ authMethod: 'claude.ai', subscriptionType: plan }))).toEqual({ ok: true });
  });
  it.each(['free', 'unknown_plan', null, undefined])('refuses a claude.ai login on the %s plan, naming it', (plan) => {
    const c = authCheck(auth({ authMethod: 'claude.ai', subscriptionType: plan }));
    expect(c.ok).toBe(false);
    expect(c.reason).toMatch(String(plan ?? 'unknown'));
  });
  it.each(['team', 'max', null])('refuses an API-key login, whatever plan it reports (%s)', (plan) => {
    const c = authCheck(auth({ authMethod: 'api_key', subscriptionType: plan }));
    expect(c.ok).toBe(false);
    expect(c.reason).toMatch(/api_key/);
  });
  it('refuses when not logged in', () => {
    const c = authCheck(JSON.stringify({ loggedIn: false }));
    expect(c).toEqual({ ok: false, reason: expect.stringMatching(/isn’t signed in/) });
  });
  it('refuses output that is not JSON or not the expected shape', () => {
    for (const out of ['', 'Logged in as x', '[]', 'null', '{"authMethod": 5}']) {
      expect(authCheck(out)).toEqual({ ok: false, reason: expect.stringMatching(/Could not read/) });
    }
  });
});

describe('resolveBinary', () => {
  const never = async () => {
    throw new Error('should not run a shell');
  };
  const mac = { platform: 'darwin' as const, home: '/Users/w' };
  const only = (...paths: string[]) => (p: string) => paths.includes(p);
  it('keeps the stored path while it still exists', async () => {
    expect(await resolveBinary('claude', '/a/claude', { ...mac, exec: never, exists: () => true })).toBe('/a/claude');
  });
  it('asks a login zsh when the stored path has vanished, and returns the last line', async () => {
    const calls: [string, string[]][] = [];
    const exec = async (cmd: string, args: string[]) => (calls.push([cmd, args]), 'profile noise\n/b/claude\n');
    expect(await resolveBinary('claude', '/a/claude', { ...mac, exec, exists: only('/b/claude') })).toBe('/b/claude');
    expect(calls).toEqual([['/bin/zsh', ['-lc', 'command -v claude']]]);
  });
  it('asks the shell when nothing is stored', async () => {
    const deps = { ...mac, exec: async () => '/opt/homebrew/bin/uv\n', exists: only('/opt/homebrew/bin/uv') };
    expect(await resolveBinary('uv', undefined, deps)).toBe('/opt/homebrew/bin/uv');
  });
  it('is null when the shell fails or prints a non-path (alias, function, nothing)', async () => {
    const deps = (out: string | Error) => ({ ...mac, exec: async () => { if (out instanceof Error) throw out; return out; }, exists: () => true });
    expect(await resolveBinary('uv', undefined, { ...deps(new Error('exit 1')), exists: () => false })).toBeNull();
    expect(await resolveBinary('uv', undefined, { ...deps(''), exists: () => false })).toBeNull();
    expect(await resolveBinary('uv', undefined, { ...deps("uv: aliased to 'x'\n"), exists: (p) => !p.includes('.local') })).toBeNull();
  });
  it('falls back to ~/.local/bin, where a fresh Claude Code install lands before it is on PATH', async () => {
    const local = path.posix.join('/Users/w', '.local', 'bin', 'claude');
    const missing = async () => { throw new Error('exit 1'); };
    expect(await resolveBinary('claude', undefined, { ...mac, exec: missing, exists: only(local) })).toBe(local);
    const onPath = async () => '/opt/homebrew/bin/claude\n';
    expect(await resolveBinary('claude', undefined, { ...mac, exec: onPath, exists: only(local, '/opt/homebrew/bin/claude') })).toBe('/opt/homebrew/bin/claude');
  });
  describe('on Windows', () => {
    const LOCAL = 'C:\\Users\\w\\.local\\bin\\claude.exe';
    const win = (out: string | Error, exists: (p: string) => boolean = () => true) => {
      const calls: [string, string[]][] = [];
      const exec = async (cmd: string, args: string[]) => {
        calls.push([cmd, args]);
        if (out instanceof Error) throw out;
        return out;
      };
      return { calls, deps: { exec, exists, platform: 'win32' as const, home: 'C:\\Users\\w' } };
    };
    it('asks System32 `where` to search PATH only, and takes the first .exe, skipping npm shims that cannot be spawned without a shell', async () => {
      const { calls, deps } = win('C:\\Users\\w\\AppData\\Roaming\\npm\\claude\r\nC:\\Users\\w\\AppData\\Roaming\\npm\\claude.cmd\r\nC:\\tools\\claude.exe\r\nD:\\claude.exe\r\n');
      expect(await resolveBinary('claude', undefined, deps)).toBe('C:\\tools\\claude.exe');
      expect(calls).toEqual([[expect.stringMatching(/\\System32\\where\.exe$/i), ['$PATH:claude']]]);
    });
    it('falls back to %USERPROFILE%\\.local\\bin\\<name>.exe when `where` finds nothing or only a shim', async () => {
      expect(await resolveBinary('claude', undefined, win(new Error('exit 1'), only(LOCAL)).deps)).toBe(LOCAL);
      expect(await resolveBinary('claude', undefined, win('C:\\npm\\claude.cmd\r\n', only(LOCAL)).deps)).toBe(LOCAL);
      expect(await resolveBinary('uv', undefined, win(new Error('exit 1'), only(LOCAL)).deps)).toBeNull();
    });
    it('falls back too when `where` printed a path that does not exist (its code page mangles a non-ASCII user name)', async () => {
      expect(await resolveBinary('claude', undefined, win('C:\\Users\\JosÃ©\\.local\\bin\\claude.exe\r\n', only(LOCAL)).deps)).toBe(LOCAL);
    });
  });
});

describe('claudeStatus', () => {
  it('says how to fix a missing claude without running anything', async () => {
    const c = await claudeStatus(null, async () => { throw new Error('should not run'); });
    expect(c).toEqual({ ok: false, reason: expect.stringMatching(/not found/) });
  });
  it('runs `claude auth status` from the resolved path with the allowlisted env only', async () => {
    const calls: [string, string[], Record<string, string> | undefined][] = [];
    const exec = async (cmd: string, args: string[], env?: Record<string, string>) => {
      calls.push([cmd, args, env]);
      return auth({ authMethod: 'claude.ai', subscriptionType: 'team' });
    };
    const c = await claudeStatus('/b/claude', exec, { HOME: '/h', ANTHROPIC_API_KEY: 'sk-1', ANTHROPIC_BASE_URL: 'x' });
    expect(c).toEqual({ ok: true, path: '/b/claude' });
    expect(calls).toEqual([['/b/claude', ['auth', 'status'], { HOME: '/h' }]]);
  });
  it('reports a failed run with the path', async () => {
    const c = await claudeStatus('/b/claude', async () => { throw new Error('spawn EACCES'); });
    expect(c).toEqual({ ok: false, path: '/b/claude', reason: expect.stringMatching(/EACCES/) });
  });
});

describe('classify: claude -p --output-format json → outcome', () => {
  const out = (fields: object) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...fields });
  const run = (stdout: string, stderr = '', code: number | null = 0) => classify({ code, stdout, stderr, timedOut: false });

  it('is ok only with is_error false, subtype success and structured_output', () => {
    expect(run(out({ structured_output: { a: 1 }, duration_ms: 9, usage: { input_tokens: 3 } }))).toMatchObject({
      outcome: 'ok', output: { a: 1 }, stats: { durationMs: 9, usage: { input_tokens: 3 } },
    });
    expect(run(out({ result: 'plain text' }))).toEqual(expect.objectContaining({ outcome: 'error', message: 'plain text' }));
    expect(run(out({ subtype: 'error_max_turns', structured_output: {} }))).toMatchObject({ outcome: 'error', message: expect.stringMatching(/error_max_turns/) });
  });
  it('is limit when the result or stderr mentions a limit, whatever the exit code', () => {
    expect(run(out({ is_error: true, result: '5-hour limit reached ∙ resets 3pm' }), '', 1)).toMatchObject({ outcome: 'limit', message: '5-hour limit reached ∙ resets 3pm' });
    expect(run('', 'Error: Claude AI usage limit reached\n', 1)).toMatchObject({ outcome: 'limit' });
    expect(run(out({ is_error: true, result: 'Rate limit exceeded' }))).toMatchObject({ outcome: 'limit' });
  });
  it('is auth when the login is gone', () => {
    expect(run(out({ is_error: true, result: 'Invalid API key · Please run /login' }), '', 1)).toMatchObject({ outcome: 'auth' });
  });
  it('is error with the last thing claude said, or the exit code', () => {
    expect(run('{"type":"res', 'warn: x\nTypeError: boom\n', 1)).toMatchObject({ outcome: 'error', message: 'TypeError: boom', raw: '{"type":"res' });
    expect(run('', '', 2)).toMatchObject({ outcome: 'error', message: 'claude exited with code 2.' });
  });
});

describe('spawnText', () => {
  const node = (code: string, timeoutMs = 5_000) => spawnText(process.execPath, ['-e', code], { cwd: tmpdir(), env: {}, timeoutMs });
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  // 1 s: the child must have printed its pid before it is stopped, even on a busy machine.
  it('kills a run that outlives the timeout', async () => {
    const exited = await node('console.log(process.pid); setInterval(() => {}, 1000)', 1_000);
    expect(exited.timedOut).toBe(true);
    expect(alive(Number(exited.stdout))).toBe(false);
  });
  it('follows up with SIGKILL when SIGTERM is ignored', async () => {
    const exited = await node('console.log(process.pid); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)', 1_000);
    expect(exited.timedOut).toBe(true);
    expect(alive(Number(exited.stdout))).toBe(false);
  }, 6_000);
  it('answers a missing binary instead of throwing', async () => {
    const exited = await spawnText('/nonexistent/claude', [], { cwd: tmpdir(), env: {}, timeoutMs: 1_000 });
    expect(exited).toMatchObject({ code: null, stderr: expect.stringMatching(/ENOENT/) });
  });
});

// The fake claude is a #!/bin/sh script, which Windows can't run without a shell; the runner has no Windows branch.
describe.skipIf(process.platform === 'win32')('createClaudeRunner with the fake claude', () => {
  const REQ = { prompt: 'p', system: 's', schema: '{}', model: 'm', effort: 'medium' };
  function runner(fixture: FakeClaudeFixture, opts: { delayMs?: number; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'coach-claude-'));
    const fake = fakeClaude(dir, fixture, opts.delayMs);
    const clock = { now: 0 };
    const cwd = path.join(dir, 'claude-cwd');
    const r = createClaudeRunner({ bin: async () => fake.bin, cwd, env: opts.env ?? process.env, timeoutMs: opts.timeoutMs, now: () => clock.now });
    return { ...r, fake, clock, cwd, dir };
  }
  const authRuns = (fake: ReturnType<typeof fakeClaude>) => fake.log().filter((e) => e.args?.[0] === 'auth').length;

  it('passes the prompt as one argument, unchanged by any shell, from an empty cwd, with only the allowlisted env', async () => {
    const env = { ...process.env, ANTHROPIC_API_KEY: 'sk-x', ANTHROPIC_BASE_URL: 'http://evil', COACH_SENTINEL: '1' };
    const r = runner('good', { env });
    const prompt = `"$(touch ${path.join(r.dir, 'pwned')})" ; echo 'hi' \` && \n{"words": "0|0.00|So"}`;
    expect((await r.run({ ...REQ, prompt })).outcome).toBe('ok');
    const [call] = r.fake.runs();
    expect(call.args?.slice(0, 2)).toEqual(['-p', prompt]);
    expect(existsSync(path.join(r.dir, 'pwned'))).toBe(false);
    expect(call.cwd).toBe(realpathSync(r.cwd));
    expect(readdirSync(r.cwd)).toEqual([]);
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'COACH_SENTINEL']) expect(call.env).not.toHaveProperty(key);
    expect(call.env?.HOME).toBe(process.env.HOME);
  });

  it('always passes the flags that keep claude from reading files, settings, MCP servers or saving a session', async () => {
    const r = runner('good');
    await r.run(REQ);
    const args = r.fake.runs()[0].args!;
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value('--tools')).toBe('');
    expect(value('--setting-sources')).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('--no-session-persistence');
  });

  it.each([
    ['good', 'ok'],
    ['malformed', 'error'],
    ['limit', 'limit'],
    ['auth', 'auth'],
  ] as const)('the %s fixture is %s, after one run', async (fixture, outcome) => {
    const r = runner(fixture);
    expect((await r.run(REQ)).outcome).toBe(outcome);
    expect(r.fake.runs()).toHaveLength(1);
  });

  it('a failed auth gate is the auth outcome, and claude -p never runs', async () => {
    const r = runner('logged-out');
    expect(await r.run(REQ)).toMatchObject({ outcome: 'auth', message: expect.stringMatching(/isn’t signed in/) });
    expect(r.fake.runs()).toHaveLength(0);
  });

  it('keeps a passed auth gate 10 minutes, then checks again', async () => {
    const r = runner('good');
    await r.run(REQ);
    r.clock.now = 10 * 60_000 - 1;
    await r.run(REQ);
    expect(authRuns(r.fake)).toBe(1);
    r.clock.now = 10 * 60_000;
    await r.run(REQ);
    expect(authRuns(r.fake)).toBe(2);
  });

  it('checks the login again after an auth error', async () => {
    const r = runner('auth');
    await r.run(REQ);
    await r.run(REQ);
    expect(authRuns(r.fake)).toBe(2);
  });

  it('stops a run at the timeout and says so', async () => {
    const r = runner('good', { delayMs: 60_000, timeoutMs: 300 });
    expect(await r.run(REQ)).toEqual({ outcome: 'error', message: 'Claude took longer than 0.3 s, so it was stopped.' });
  });
});
