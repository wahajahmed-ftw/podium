import { describe, expect, it } from 'vitest';
import { killTree } from './kill-tree';

const child = (pid?: number) => ({ pid, signals: [] as string[], kill(s?: NodeJS.Signals) { this.signals.push(s!); return true; } });

describe('killTree', () => {
  it('on Windows ends the whole tree with System32 taskkill, by pid, instead of a signal', () => {
    const c = child(4242);
    const runs: [string, string[]][] = [];
    killTree(c, 'SIGTERM', 'win32', (cmd, args) => runs.push([cmd, args]));
    expect(runs).toEqual([[expect.stringMatching(/\\System32\\taskkill\.exe$/i), ['/PID', '4242', '/T', '/F']]]);
    expect(c.signals).toEqual([]);
  });
  it('on macOS sends the signal it was given and runs nothing', () => {
    const c = child(4242);
    const runs: string[] = [];
    killTree(c, 'SIGTERM', 'darwin', (cmd) => runs.push(cmd));
    expect(c.signals).toEqual(['SIGTERM']);
    expect(runs).toEqual([]);
  });
  it('falls back to a signal on Windows when the process never got a pid (it failed to start)', () => {
    const c = child(undefined);
    killTree(c, 'SIGKILL', 'win32', () => { throw new Error('should not run taskkill'); });
    expect(c.signals).toEqual(['SIGKILL']);
  });
});
