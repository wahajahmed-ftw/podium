import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { installCommand, signInCommand } from './claude-install';

const scratch = () => mkdtempSync(path.join(tmpdir(), 'claude-install-'));
const script = (file: string, body: string) => (writeFileSync(file, `#!/bin/sh\n${body}\n`), chmodSync(file, 0o755), file);

describe.skipIf(process.platform === 'win32')('Mac', () => {
  it('fails the install when the download fails, instead of running an empty script and calling it done', () => {
    const bin = scratch();
    script(path.join(bin, 'curl'), 'exit 6'); // what curl -f returns when the host can't be resolved
    const { cmd, args } = installCommand('darwin');
    expect(spawnSync(cmd, args, { env: { PATH: `${bin}:/usr/bin:/bin` } }).status).not.toBe(0);
  });

  it("hands Terminal a script that runs the claude path intact, whatever quotes or spaces it has", () => {
    const dir = scratch();
    // A stand-in for claude that prints the path it was run as.
    const claude = script(path.join(dir, `o'neil "odd" \\ claude`), 'printf %s "$0"');
    const { cmd, args } = signInCommand('darwin', claude, dir);
    expect([cmd, ...args.slice(0, 2)]).toEqual(['/usr/bin/open', '-a', 'Terminal']);
    expect(execFileSync(args[2], { encoding: 'utf8' })).toBe(claude); // run directly, without opening Terminal
  });
});
