import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundledUv, runStep, sidecarPaths, uvEnv } from './sidecar-setup';

const APP = { appPath: '/repo', resourcesPath: '/Applications/Speaking Coach.app/Contents/Resources', userData: '/Users/w/Library/Application Support/Speaking Coach' };

describe('sidecarPaths and uvEnv', () => {
  it('packaged: runs the bundled source, with its virtualenv in userData, never inside the signed app', () => {
    const paths = sidecarPaths({ ...APP, packaged: true });
    expect(paths.project).toBe(path.join(APP.resourcesPath, 'sidecar'));
    const env = uvEnv(paths, { HOME: '/Users/w' });
    expect(env.UV_PROJECT_ENVIRONMENT).toBe(path.join(APP.userData, 'sidecar-env'));
    expect(env).toMatchObject({ HOME: '/Users/w', PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: path.join(APP.resourcesPath, 'sidecar', 'src') });
  });
  it("dev: runs the repo's sidecar with its own .venv", () => {
    const paths = sidecarPaths({ ...APP, packaged: false });
    expect(paths.project).toBe(path.join('/repo', 'sidecar'));
    expect(uvEnv(paths, { PYTHONPATH: '/elsewhere' })).toMatchObject({ PYTHONPATH: path.join('/repo', 'sidecar', 'src') });
    expect(uvEnv(paths, {}).UV_PROJECT_ENVIRONMENT).toBeUndefined();
  });
  it("makes Python read and write UTF-8 whatever the code page, so a non-ASCII user name in a path survives Windows' stdin", () => {
    expect(uvEnv(sidecarPaths({ ...APP, packaged: true }), {}).PYTHONUTF8).toBe('1');
  });
});

describe('bundledUv', () => {
  it('packaged: the uv shipped in Resources/bin, uv.exe on Windows', () => {
    expect(bundledUv({ packaged: true, resourcesPath: '/Applications/Podium.app/Contents/Resources' }, 'darwin')).toBe('/Applications/Podium.app/Contents/Resources/bin/uv');
    expect(bundledUv({ packaged: true, resourcesPath: '/P/resources' }, 'win32')).toBe(path.join('/P/resources', 'bin', 'uv.exe'));
  });
  it('dev: none, so the one on PATH is used', () => {
    expect(bundledUv({ packaged: false, resourcesPath: '/r' }, 'darwin')).toBeUndefined();
  });
});

// A real child process stands in for uv: node, printing what uv and the Hugging Face progress bars print.
const node = (script: string, onLine: (line: string) => void = () => {}) =>
  runStep(process.execPath, ['-e', script], { cwd: process.cwd(), env: { PATH: process.env.PATH } }, onLine);

describe('runStep', () => {
  it('hands over every line from stdout and stderr, splitting progress-bar redraws and the last unterminated line', async () => {
    const lines: string[] = [];
    await node(`process.stdout.write('Resolved 66 packages\\n'); process.stderr.write('model: 10%\\rmodel: 55%\\rmodel: 100%\\n\\nInstalled')`, (l) => lines.push(l));
    expect(lines.sort()).toEqual(['Installed', 'Resolved 66 packages', 'model: 100%', 'model: 10%', 'model: 55%'].sort());
  });
  it('rejects with the exit code and the last lines, so the Setup check can say why', async () => {
    const script = `for (let i = 1; i <= 7; i++) console.error('line ' + i); process.exit(2)`;
    await expect(node(script)).rejects.toThrow(/failed \(exit 2\)\. line 3 \| line 4 \| line 5 \| line 6 \| line 7$/);
  });
  it('stops the command when cancelled, and says so rather than reporting a failure', async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const run = runStep(process.execPath, ['-e', `console.log(process.pid); setInterval(() => {}, 1000)`], { cwd: process.cwd(), env: {}, signal: controller.signal }, (l) => {
      lines.push(l);
      controller.abort();
    });
    await expect(run).rejects.toThrow(/^Cancelled$/);
    expect(() => process.kill(Number(lines[0]), 0)).toThrow(/ESRCH/); // gone, not left running
    await expect(runStep(process.execPath, ['-e', ''], { cwd: process.cwd(), env: {}, signal: controller.signal }, () => {})).rejects.toThrow(/^Cancelled$/);
  });
  it('rejects when the binary is missing', async () => {
    await expect(runStep('/nonexistent/uv', ['sync'], { cwd: process.cwd(), env: {} }, () => {})).rejects.toThrow(/ENOENT/);
  });
});
