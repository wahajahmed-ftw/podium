import { spawn } from 'node:child_process';
import path from 'node:path';
import { killTree } from '@main/kill-tree/kill-tree';
import type { SetupPart } from '@shared/bridge-contract/bridge-contract';

/** Where the sidecar's uv project is, and the virtualenv uv puts its packages in (undefined: the project's own .venv). */
export interface SidecarPaths {
  project: string;
  venv?: string;
}

/**
 * Dev and E2E run the repo's sidecar/ with its own .venv. The packaged app ships only the sidecar's source in
 * Contents/Resources/sidecar (read-only, and inside the code signature), so its virtualenv lives in userData.
 */
export function sidecarPaths(app: { packaged: boolean; appPath: string; resourcesPath: string; userData: string }): SidecarPaths {
  return app.packaged
    ? { project: path.join(app.resourcesPath, 'sidecar'), venv: path.join(app.userData, 'sidecar-env') }
    : { project: path.join(app.appPath, 'sidecar') };
}

/** The packaged app runs the uv it ships (Resources/bin, from scripts/fetch-uv.mjs); undefined in dev, which uses the one on PATH. */
export function bundledUv(app: { packaged: boolean; resourcesPath: string }, platform: NodeJS.Platform = process.platform): string | undefined {
  return app.packaged ? path.join(app.resourcesPath, 'bin', platform === 'win32' ? 'uv.exe' : 'uv') : undefined;
}

/**
 * The env for every uv call: the virtualenv outside the app bundle, the sidecar's code imported straight from its src/,
 * and no .pyc files written beside it. The virtualenv holds only the locked dependencies, never the project itself, so a
 * rebuilt or moved app (new path, new file times) doesn't make it stale.
 */
export function uvEnv(paths: SidecarPaths, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // PYTHONUTF8: Windows' Python would read the JSON lines on stdin in the ANSI code page, mangling a non-ASCII user name in paths.
  return { ...base, PYTHONPATH: path.join(paths.project, 'src'), PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1', ...(paths.venv ? { UV_PROJECT_ENVIRONMENT: paths.venv } : {}) };
}

// --inexact: extra packages (a dev .venv's own install of the project, pytest) are fine, as they are for `uv run`.
const SYNC = ['sync', '--frozen', '--no-install-project', '--inexact'];
/** Exits 0 only when the virtualenv has everything in uv.lock. Reads uv's cache, never the network. */
export const CHECK_ARGS = [...SYNC, '--check'];
/** The sidecar itself. --no-sync: it never installs anything at runtime (that is the setup job's) and runs offline. */
export const SERVE_ARGS = ['run', '--frozen', '--no-sync', 'python', '-m', 'coach_sidecar'];
/** The uv arguments for each part of the one-time setup job. Both need the network. */
export const SETUP_ARGS: Record<SetupPart, string[]> = {
  packages: SYNC,
  model: ['run', '--frozen', '--no-sync', 'python', '-m', 'coach_sidecar.download'],
};

/**
 * Runs a setup command and hands over each output line as it comes (uv and the Hugging Face progress bars redraw with \r,
 * so those count as line ends too). Rejects with the last few lines when the command fails, and with 'Cancelled' when `signal`
 * stops it (uv passes the SIGTERM on to its Python child).
 */
export function runStep(
  cmd: string,
  args: string[],
  { signal, ...opts }: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
  onLine: (line: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled'));
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    // SIGKILL if SIGTERM hasn't ended it in 5 s, so a cancel never waits for a download to finish.
    const stop = () => {
      killTree(child, 'SIGTERM');
      setTimeout(() => child.exitCode === null && child.signalCode === null && killTree(child, 'SIGKILL'), 5_000).unref();
    };
    signal?.addEventListener('abort', stop, { once: true });
    const tail: string[] = [];
    const buffers = { stdout: '', stderr: '' };
    const read = (stream: keyof typeof buffers, text: string, end = false) => {
      const parts = (buffers[stream] + text).split(/[\r\n]/);
      buffers[stream] = end ? '' : parts.pop()!;
      for (const line of parts.map((l) => l.trim()).filter(Boolean)) {
        tail.push(line);
        if (tail.length > 5) tail.shift();
        onLine(line);
      }
    };
    child.stdout.setEncoding('utf8').on('data', (text: string) => read('stdout', text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => read('stderr', text));
    child.on('error', reject);
    child.on('close', (code, killedBy) => {
      signal?.removeEventListener('abort', stop);
      read('stdout', '', true);
      read('stderr', '', true);
      if (signal?.aborted) reject(new Error('Cancelled'));
      else if (code === 0) resolve();
      else reject(new Error(`${path.basename(cmd)} ${args[0]} failed (${killedBy ?? `exit ${code}`}). ${tail.join(' | ')}`.trim()));
    });
  });
}
