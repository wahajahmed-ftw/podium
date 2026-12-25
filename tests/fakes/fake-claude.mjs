#!/usr/bin/env node
// Stands in for `claude` in bridge and E2E tests (CLAUDE_BIN, unpackaged only). Main gives claude only the allowlisted env,
// so the wrapper that fake-claude-wrapper.ts writes passes the fixture, a log file and a delay as the first three arguments.
// `auth status` answers a Team login (or a logged-out one for the `logged-out` fixture); `-p` prints
// tests/fixtures/claude/<fixture>.json's stdout and stderr and exits with its exitCode.
import { appendFileSync, readFileSync } from 'node:fs';

const [fixture, log, delayMs, ...args] = process.argv.slice(2);
const note = (entry) => appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
note({ args, env: process.env, cwd: process.cwd(), start: Date.now() });

if (args[0] === 'auth') {
  const team = fixture !== 'logged-out';
  process.stdout.write(JSON.stringify(team ? { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'team' } : { loggedIn: false }));
  process.exit(team ? 0 : 1);
}
const { stdout, stderr = '', exitCode = 0 } = JSON.parse(readFileSync(new URL(`../fixtures/claude/${fixture}.json`, import.meta.url), 'utf8'));
await new Promise((r) => setTimeout(r, Number(delayMs)));
process.stderr.write(stderr);
process.stdout.write(typeof stdout === 'string' ? stdout : JSON.stringify(stdout));
note({ end: Date.now() });
process.exitCode = exitCode;
