import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const FAKE = path.join(__dirname, 'fake-claude.mjs');

export type FakeClaudeFixture = 'good' | 'missing-rating' | 'out-of-range' | 'malformed' | 'wrong-quote' | 'limit' | 'auth' | 'logged-out';
/** One line per process start (args, env, cwd) and one per -p run that finished. */
export interface FakeClaudeLog {
  pid: number;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  start?: number;
  end?: number;
}

/** A `claude` stand-in for CLAUDE_BIN: a wrapper script in `dir` that runs the fake with `fixture`, after `delayMs` per -p run. */
export function fakeClaude(dir: string, fixture: FakeClaudeFixture, delayMs = 0) {
  const bin = path.join(dir, `claude-${fixture}`);
  const log = `${bin}.log`;
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  writeFileSync(bin, `#!/bin/sh\nexec ${q(process.execPath)} ${q(FAKE)} ${q(fixture)} ${q(log)} ${delayMs} "$@"\n`);
  chmodSync(bin, 0o755);
  const entries = (): FakeClaudeLog[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    bin,
    log: entries,
    /** The -p runs started so far. */
    runs: () => entries().filter((e) => e.args?.[0] === '-p'),
  };
}
