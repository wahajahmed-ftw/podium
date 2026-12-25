import { execFile } from 'node:child_process';
import path from 'node:path';

/** A Windows system tool by full path, so a same-named exe in the current folder is never run instead. */
export const system32 = (exe: string): string => path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe);

/**
 * Stops a child process. On Windows a signal ends only that one process (uv's Python child would live on), so
 * `taskkill /T /F` ends the whole tree at once; there is no gentle first step there.
 */
export function killTree(
  child: { pid?: number; kill(signal?: NodeJS.Signals): boolean },
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  run: (cmd: string, args: string[]) => void = (cmd, args) => void execFile(cmd, args, { windowsHide: true }, () => {}), // "not found" once it has exited
): void {
  if (platform === 'win32' && child.pid !== undefined) run(system32('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F']);
  else child.kill(signal);
}
