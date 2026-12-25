import { writeFileSync } from 'node:fs';
import path from 'node:path';

/** A command to spawn without a shell of ours: the binary and its arguments, exactly as written. */
export interface Command {
  cmd: string;
  args: string[];
}

/**
 * Anthropic's official Claude Code installer; it puts `claude` in ~/.local/bin (%USERPROFILE%\.local\bin on Windows).
 * pipefail: without it a failed download pipes an empty script to bash, which exits 0 and the install looks done.
 */
export function installCommand(platform: NodeJS.Platform): Command {
  return platform === 'win32'
    ? { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'] }
    : { cmd: '/bin/bash', args: ['-o', 'pipefail', '-c', 'curl -fsSL https://claude.ai/install.sh | bash'] };
}

const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Opens a terminal window running `claude`, whose first run signs in through the browser; sign-in needs a real terminal.
 * Mac: writes an executable .command file into `dir` and hands it to Terminal with `open`, which needs no Apple Events
 * permission. Windows: a new PowerShell window (spawn it detached, which gives it its own console).
 */
export function signInCommand(platform: NodeJS.Platform, claude: string, dir: string): Command {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoExit', '-Command', `& '${claude.replaceAll("'", "''")}'`] };
  const file = path.join(dir, 'Sign in to Claude.command');
  writeFileSync(file, `#!/bin/sh\nexec ${shellQuote(claude)}\n`, { mode: 0o755 });
  return { cmd: '/usr/bin/open', args: ['-a', 'Terminal', file] };
}
