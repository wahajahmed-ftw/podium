import { execFile, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { Check } from '@shared/bridge-contract/bridge-contract';
import { killTree, system32 } from '@main/kill-tree/kill-tree';

/** Runs a binary without a shell and resolves its stdout. */
export type Exec = (cmd: string, args: string[], env?: Record<string, string>) => Promise<string>;

/**
 * stdin is closed so an interactive shell never waits; SIGKILL because zsh can ignore SIGTERM.
 * A non-zero exit that still printed something resolves, because `claude auth status` may exit 1 with its JSON when logged out.
 */
export const execFileText: Exec = (cmd, args, env) =>
  new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { env, timeout: 15_000, killSignal: 'SIGKILL', windowsHide: true }, (err, stdout) =>
      err && !stdout.trim() ? reject(err) : resolve(stdout),
    );
    child.stdin?.end();
  });

const ALLOWED_ENV = ['HOME', 'USER', 'PATH', 'LANG', 'TMPDIR'];
// Windows programs need these to find the profile, temp dir and system DLLs (without SystemRoot, networking fails);
// Claude Code also looks for Git Bash in Program Files or at CLAUDE_CODE_GIT_BASH_PATH.
const WINDOWS_ENV = ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT', 'ProgramFiles', 'CLAUDE_CODE_GIT_BASH_PATH'];

/** The only env `claude` ever gets, so an API key or another provider can never be picked up. */
export function claudeEnv(source: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of platform === 'win32' ? [...ALLOWED_ENV, ...WINDOWS_ENV] : ALLOWED_ENV) if (source[key] !== undefined) env[key] = source[key];
  return env;
}

const AuthStatus = z.object({
  loggedIn: z.boolean().optional(),
  authMethod: z.string().optional(),
  subscriptionType: z.string().nullish(),
});

/** The claude.ai plans that include Claude Code; an API key or any other login is refused. */
const PLANS = ['pro', 'max', 'team', 'enterprise'];

/** Parses `claude auth status` (JSON by default). Only a claude.ai login on a Pro, Max, Team or Enterprise plan passes. */
export function authCheck(stdout: string): Check {
  let status: z.infer<typeof AuthStatus>;
  try {
    status = AuthStatus.parse(JSON.parse(stdout));
  } catch {
    return { ok: false, reason: 'Could not read the output of `claude auth status`.' };
  }
  const { loggedIn, authMethod, subscriptionType } = status;
  if (authMethod === 'claude.ai' && PLANS.includes(subscriptionType ?? '')) return { ok: true };
  if (loggedIn === false) return { ok: false, reason: 'Claude isn’t signed in. Run `claude auth login` in Terminal and sign in with your Claude account.' };
  if (authMethod !== 'claude.ai')
    return { ok: false, reason: `Logged in with ${authMethod ?? 'an unknown method'}, not a claude.ai account. Run \`claude auth login\` and sign in with your Claude account.` };
  return { ok: false, reason: `Signed in on the ${subscriptionType ?? 'unknown'} plan. Coaching needs a Pro, Max, Team or Enterprise plan.` };
}

export type Tool = 'claude' | 'uv';

/**
 * Where a tool lives. An app opened from Finder has a bare PATH, so ask a login zsh; Windows apps get
 * the user's PATH, so `where` is enough there. Then ~/.local/bin, where Claude Code's installer puts it: a fresh
 * install isn't on PATH until a new login. The stored path is kept while it exists; claude's moves with each nvm Node
 * version, so a vanished one is looked up again.
 */
export async function resolveBinary(
  name: Tool,
  stored: string | undefined,
  deps: { exec: Exec; exists: (path: string) => boolean; platform?: NodeJS.Platform; home?: string },
): Promise<string | null> {
  const { exec, exists, platform = process.platform, home = homedir() } = deps;
  if (stored && exists(stored)) return stored;
  const win = platform === 'win32';
  try {
    // $PATH: makes `where` search PATH only, not the current folder first.
    const out = await (win ? exec(system32('where.exe'), [`$PATH:${name}`]) : exec('/bin/zsh', ['-lc', `command -v ${name}`]));
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    // zsh: the last line (a profile may print first; an alias or function prints a non-path). where: every match in PATH
    // order, and only an .exe will do, because a .cmd or extensionless npm shim can't be spawned without a shell.
    const found = win ? lines.find((l) => path.win32.isAbsolute(l) && /\.exe$/i.test(l)) : lines.at(-1);
    // exists: `where` prints in the console code page, which mangles a non-ASCII user name; the fallback below is exact.
    if (found && (win || found.startsWith('/')) && exists(found)) return found;
  } catch {
    // `command -v` and `where` exit 1 when the tool is missing
  }
  const local = win ? path.win32.join(home, '.local', 'bin', `${name}.exe`) : path.posix.join(home, '.local', 'bin', name);
  return exists(local) ? local : null;
}

/** The Setup check's Claude item: found, and logged in on a plan that includes Claude Code. */
export async function claudeStatus(path: string | null, exec: Exec, env: NodeJS.ProcessEnv = process.env): Promise<Check> {
  if (!path) return { ok: false, reason: 'claude not found on your login shell PATH. Install Claude Code, then reopen the app.' };
  try {
    return { ...authCheck(await exec(path, ['auth', 'status'], claudeEnv(env))), path };
  } catch (err) {
    return { ok: false, path, reason: `\`claude auth status\` failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export type ClaudeOutcome = 'ok' | 'limit' | 'error' | 'auth';
/** What one `claude -p` run came to. `raw` is its stdout (claude-raw.json); `stats` is logged, never shown. */
export type ClaudeRun = ({ outcome: 'ok'; output: unknown } | { outcome: Exclude<ClaudeOutcome, 'ok'>; message: string }) & {
  raw?: string;
  stats?: { durationMs?: number; usage?: unknown; costUsd?: number };
};

/** The CLI's wording for a limit or a lost login is unverified, so the patterns live here and only here. */
export const LIMIT_PATTERN = /usage limit|rate limit|limit reached|resets? at/i;
export const AUTH_PATTERN = /please run \/login|not logged in|invalid api key|oauth token|authentication_error/i;

const CliResult = z.object({
  is_error: z.boolean(),
  subtype: z.string(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  duration_ms: z.number().optional(),
  usage: z.unknown().optional(),
  total_cost_usd: z.number().optional(), // notional on a seat
});
export interface Exited {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** `claude -p --output-format json`'s exit → outcome. Success needs is_error false, subtype success and structured_output. */
export function classify({ code, stdout, stderr }: Exited): ClaudeRun {
  let result: z.infer<typeof CliResult> | undefined;
  try {
    result = CliResult.parse(JSON.parse(stdout));
  } catch {
    result = undefined;
  }
  const extra = { raw: stdout.trim() ? stdout : undefined, stats: result && { durationMs: result.duration_ms, usage: result.usage, costUsd: result.total_cost_usd } };
  if (result && !result.is_error && result.subtype === 'success' && result.structured_output !== undefined)
    return { outcome: 'ok', output: result.structured_output, ...extra };
  const said = [result?.result, stderr].filter(Boolean).join('\n').trim();
  const message =
    said.split('\n').filter((l) => l.trim()).at(-1)?.trim().slice(0, 300) ??
    (result ? `Claude answered without coaching (${result.subtype}).` : code ? `claude exited with code ${code}.` : "Claude's reply could not be read.");
  const outcome = LIMIT_PATTERN.test(said) ? 'limit' : AUTH_PATTERN.test(said) ? 'auth' : 'error';
  return { outcome, message, ...extra };
}

/** Runs a binary with no shell, so every argument reaches it as written. On timeout: SIGTERM, then SIGKILL 3 s later; on Windows taskkill. */
export function spawnText(cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<Exited> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let [stdout, stderr, timedOut] = ['', '', false];
    let kill: NodeJS.Timeout | undefined;
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, 'SIGTERM');
      kill = setTimeout(() => killTree(child, 'SIGKILL'), 3_000);
    }, opts.timeoutMs);
    const end = (code: number | null, err?: Error) => {
      clearTimeout(timer);
      clearTimeout(kill);
      resolve({ code, stdout, stderr: err ? err.message : stderr, timedOut });
    };
    child.on('error', (err) => end(null, err)); // e.g. ENOENT: the binary vanished
    child.on('close', (code) => end(code));
  });
}

const AUTH_OK_MS = 10 * 60_000;

/**
 * `claude -p` on their Claude plan: allowlisted env, an empty cwd (no project CLAUDE.md), no tools, no session saved,
 * no MCP, no settings. The auth gate's pass is kept 10 minutes; a failed gate or an auth error is never kept.
 * Never retries: one call, one outcome.
 */
export function createClaudeRunner(deps: {
  bin: () => Promise<string | null>;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  exec?: Exec;
  timeoutMs?: number;
  now?: () => number;
}) {
  const { bin, cwd, env = process.env, exec = execFileText, timeoutMs = 120_000, now = Date.now } = deps;
  let authOkUntil = 0;
  return {
    async run(req: { prompt: string; system: string; schema: string; model: string; effort: string }): Promise<ClaudeRun> {
      const path = await bin();
      if (!path) return { outcome: 'error', message: 'claude not found on your login shell PATH. Install Claude Code, then reopen the app.' };
      if (now() >= authOkUntil) {
        const gate = await claudeStatus(path, exec, env);
        if (!gate.ok) return { outcome: 'auth', message: gate.reason ?? 'Claude is not logged in.' };
        authOkUntil = now() + AUTH_OK_MS;
      }
      const args = ['-p', req.prompt, '--output-format', 'json', '--json-schema', req.schema, '--tools', '', '--no-session-persistence',
        '--strict-mcp-config', '--setting-sources', '', '--system-prompt', req.system, '--model', req.model, '--effort', req.effort];
      mkdirSync(cwd, { recursive: true }); // kept empty: nothing is ever written there
      const exited = await spawnText(path, args, { cwd, env: claudeEnv(env), timeoutMs });
      if (exited.timedOut) return { outcome: 'error', message: `Claude took longer than ${timeoutMs / 1000} s, so it was stopped.` };
      const run = classify(exited);
      if (run.outcome === 'auth') authOkUntil = 0;
      return run;
    },
  };
}
export type ClaudeRunner = ReturnType<typeof createClaudeRunner>;
