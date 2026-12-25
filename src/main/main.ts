/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, statfsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, protocol, session, shell } from 'electron';
import type { AppStatus, Check } from '@shared/bridge-contract/bridge-contract';
import { APP_SCHEME, createAppWindow, serveRenderer } from '@main/app-window/app-window';
import { installCommand, signInCommand } from '@main/claude-install/claude-install';
import { claudeStatus, createClaudeRunner, execFileText, resolveBinary, type Tool } from '@main/claude-runner/claude-runner';
import { openDb } from '@main/db/db';
import { makeHandlers, registerIpc } from '@main/ipc/ipc';
import { createLogger } from '@main/logger/logger';
import { mediaStatus, requestMedia } from '@main/media-access/media-access';
import { MEDIA_SCHEME, serveMedia } from '@main/media-protocol/media-protocol';
import { installPermissionHandlers } from '@main/security/security';
import { createPipeline } from '@main/pipeline/pipeline';
import { createCoach } from '@main/pipeline/stages/coach';
import { openSessionStore } from '@main/session-store/session-store';
import { openSettings } from '@main/settings/settings';
import { createSetupJob } from '@main/setup-job/setup-job';
import { squirrelArgs, updateExe } from '@main/squirrel-startup/squirrel-startup';
import { torchExtra } from '@main/torch-extra/torch-extra';
import { createSidecarClient, sidecarStatus, type SidecarProcess } from '@main/sidecar-client/sidecar-client';
import { bundledUv, CHECK_ARGS, runStep, SERVE_ARGS, SETUP_ARGS, sidecarPaths, uvEnv } from '@main/sidecar-setup/sidecar-setup';

// Run by the Windows installer or uninstaller: make or remove the shortcuts, quit, and start nothing else.
const squirrel = squirrelArgs(process.argv);
if (squirrel?.length) spawn(updateExe(), squirrel, { detached: true }).on('close', () => app.quit()).on('error', () => app.quit());
else if (squirrel) app.quit();

// Keep the pre-rename data folder: Electron names userData after the app, and "Podium" would start empty.
app.setPath('userData', path.join(app.getPath('appData'), 'Speaking Coach'));
// Unpackaged only (dev and E2E): a scratch userData, so tests never touch the user's real settings, and a fake sidecar (no model).
if (!app.isPackaged && process.env.SPEAKING_COACH_USER_DATA) app.setPath('userData', process.env.SPEAKING_COACH_USER_DATA);
const FAKE_SIDECAR = app.isPackaged ? undefined : process.env.SPEAKING_COACH_FAKE_SIDECAR;
const CLAUDE_BIN = app.isPackaged ? undefined : process.env.CLAUDE_BIN; // tests' fake claude (tests/fakes/fake-claude.mjs)
// E2E runs on Chromium's fake camera and mic, which need no macOS permission; asking would show the real prompt.
const FAKE_MEDIA = !app.isPackaged && process.env.SPEAKING_COACH_FAKE_MEDIA === '1';
// Bundled into the renderer by scripts/fetch-mediapipe.mjs (src/renderer/public/mediapipe/); the camera needs them.
const FACE_FILES = ['face_landmarker.task', 'wasm/vision_wasm_module_internal.js', 'wasm/vision_wasm_module_internal.wasm'];
protocol.registerSchemesAsPrivileged([APP_SCHEME, MEDIA_SCHEME]);

app.whenReady().then(() => {
  if (squirrel) return;
  if (!app.isPackaged) app.dock?.setIcon(path.join(app.getAppPath(), 'build', 'icon.png')); // the packaged app gets the .icns
  const userData = app.getPath('userData');
  const log = createLogger(path.join(userData, 'logs', 'main.log'));
  log.info('started', { version: app.getVersion(), packaged: app.isPackaged });
  const settings = openSettings(path.join(userData, 'settings.json'), log);
  const db = openDb(path.join(userData, 'db', 'coach.sqlite'));
  const sessionsRoot = path.join(userData, 'sessions');
  const devServer = app.isPackaged ? undefined : MAIN_WINDOW_VITE_DEV_SERVER_URL;
  const emit: Parameters<typeof createPipeline>[0]['emit'] = (event, payload) =>
    BrowserWindow.getAllWindows().forEach((w) => w.webContents.send(event, payload));
  const rendererDir = path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}`);
  // Windows: the multi-GB virtualenv goes in Local, not Roaming AppData, which a domain profile would sync.
  const envRoot = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Speaking Coach') : userData;
  const sidecarDir = sidecarPaths({ packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath, userData: envRoot });
  const uvOptions = { cwd: sidecarDir.project, env: uvEnv(sidecarDir, process.env) };
  // Windows' PyTorch build, for every `uv sync` (the --check one too, or it compares against the wrong torch).
  const torchArgs = torchExtra().then((extra) => (extra ? ['--extra', extra] : []));

  // Resolve each tool, and remember a new (or vanished) path in settings.
  const uvBundled = bundledUv({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
  const resolve = async (name: Tool) => {
    if (name === 'claude' && CLAUDE_BIN) return CLAUDE_BIN;
    if (name === 'uv' && uvBundled) return uvBundled;
    const found = await resolveBinary(name, settings.get().toolPaths[name], { exec: execFileText, exists: existsSync });
    const toolPaths = settings.get().toolPaths;
    if (found !== (toolPaths[name] ?? null)) settings.update({ toolPaths: { ...toolPaths, [name]: found ?? undefined } });
    return found;
  };

  // Started on first use and kept warm; its stderr goes to logs/sidecar.log. Offline: the model was downloaded at setup.
  const sidecar = createSidecarClient(async () => {
    const stderr = openSync(path.join(userData, 'logs', 'sidecar.log'), 'a');
    try {
      // Typed as SidecarProcess: stdin and stdout are pipes, so never null.
      if (FAKE_SIDECAR) return spawn(FAKE_SIDECAR, [], { stdio: ['pipe', 'pipe', stderr] }) as SidecarProcess;
      const uv = await resolve('uv');
      if (!uv) throw new Error('uv not found. Install with: brew install uv');
      return spawn(uv, SERVE_ARGS, {
        cwd: uvOptions.cwd,
        stdio: ['pipe', 'pipe', stderr],
        windowsHide: true,
        env: { ...uvOptions.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' },
      }) as SidecarProcess;
    } finally {
      closeSync(stderr); // the child holds its own copy
    }
  }, log);
  const modelCheck = async (): Promise<Check> => {
    try {
      const health = await sidecar.call<{ modelDownloaded: boolean; model: string }>('health');
      return health.modelDownloaded ? { ok: true, path: health.model } : { ok: false, reason: 'Not downloaded yet. Press Download model (one time, needs the internet, about 1.5 GB).' };
    } catch (err) {
      return { ok: false, reason: `The sidecar did not start: ${err instanceof Error ? err.message : String(err)}. Open Setup check and press Set up transcriber.` };
    }
  };
  // Checked before the sidecar is started, which would fail without the packages.
  const envCheck = async (uv: string): Promise<Check> =>
    runStep(uv, [...CHECK_ARGS, ...(await torchArgs)], uvOptions, () => {}).then(
      () => ({ ok: true, path: sidecarDir.venv ?? path.join(sidecarDir.project, '.venv') }),
      () => ({ ok: false, reason: 'Not installed yet (or out of date). Press Set up transcriber (one time, needs the internet, about 1 GB).' }),
    );
  const faceCheck = (): Check => {
    const dir = devServer ? path.join(app.getAppPath(), 'src/renderer/public/mediapipe') : path.join(rendererDir, 'mediapipe');
    const missing = FACE_FILES.filter((file) => !existsSync(path.join(dir, file)));
    return missing.length
      ? { ok: false, reason: `Missing ${missing.join(', ')}. Run npm install in the repo, then rebuild the app. Only the camera needs these.` }
      : { ok: true, path: dir };
  };
  const getStatus = async (): Promise<AppStatus> => {
    const [claude, uv] = await Promise.all([resolve('claude'), resolve('uv')]);
    const env = FAKE_SIDECAR ? { ok: true, path: 'fake sidecar' } : uv ? await envCheck(uv) : { ok: false, reason: 'Needs uv first.' };
    const model = !uv ? { ok: false, reason: 'Needs uv first.' } : env.ok ? await modelCheck() : { ok: false, reason: 'Needs the transcriber set up first.' };
    const status = {
      claude: await claudeStatus(claude, execFileText),
      sidecar: sidecarStatus(uv, env, model),
      faceFiles: faceCheck(),
      media: mediaStatus(),
    };
    log.info('status', status);
    return status;
  };
  // Packages, then the model, as one job; its progress reaches the renderer as setup.progress.
  const setupJob = createSetupJob({
    needs: async () => {
      const uv = await resolve('uv');
      const packages = !uv || !(await envCheck(uv)).ok;
      return { packages, model: packages || !(await modelCheck()).ok };
    },
    freeBytes: async () => {
      const { bavail, bsize } = statfsSync(userData); // the virtualenv, uv's cache and the model all live under the home folder
      return bavail * bsize;
    },
    // shortcut: 5 GB is a rough size for the cu128 PyTorch wheels unpacked; measure on the first real Windows run.
    extraPackageBytes: async () => ((await torchArgs).includes('cu128') ? 5e9 : 0),
    run: async (part, onLine, signal) => {
      const uv = await resolve('uv');
      if (!uv) throw new Error('uv not found. Install with: brew install uv');
      log.info('setup part started', { part });
      try {
        const args = part === 'packages' ? [...SETUP_ARGS.packages, ...(await torchArgs)] : SETUP_ARGS.model;
        await runStep(uv, args, { ...uvOptions, signal }, onLine);
      } catch (err) {
        log.error('setup part failed', { part, error: err instanceof Error ? err.message : String(err) }); // the tool's own words stay in the log
        throw err;
      }
      log.info('setup part finished', { part });
    },
    emit: (progress) => emit('setup.progress', progress),
  });
  const runSetup = () =>
    setupJob.start().catch((err: unknown) => {
      log.error('setup failed', err);
      throw err;
    });

  // Claude Code for someone who doesn't have it: Anthropic's installer, then a terminal window to sign in.
  let installingClaude: Promise<void> | undefined;
  const claudeCode = {
    install: () =>
      (installingClaude ??= (async () => {
        const { cmd, args } = installCommand(process.platform);
        log.info('claude code install started');
        // A stalled download must not leave every later press joining a run that never ends.
        await runStep(cmd, args, { cwd: homedir(), env: process.env, signal: AbortSignal.timeout(10 * 60_000) }, (line) => emit('claude.installProgress', { line }));
        log.info('claude code install finished');
      })()
        .catch((err: unknown) => {
          log.error('claude code install failed', err);
          throw new Error("Couldn't install Claude Code. Check your internet connection, then try again.");
        })
        .finally(() => (installingClaude = undefined))),
    signIn: async () => {
      const bin = await resolve('claude');
      if (!bin) throw new Error('Claude Code is not installed yet. Press Install Claude Code first.');
      const { cmd, args } = signInCommand(process.platform, bin, mkdtempSync(path.join(tmpdir(), 'podium-')));
      if (process.platform === 'win32')
        return new Promise<void>((done, fail) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).once('spawn', done).once('error', fail).unref());
      await runStep(cmd, args, { cwd: homedir(), env: process.env }, () => {}).catch((err: unknown) => {
        log.error('opening Terminal for sign-in failed', err);
        throw new Error("Couldn't open Terminal. Open Terminal yourself, type claude and press Return to sign in.");
      });
    },
  };

  const claude = createClaudeRunner({ bin: () => resolve('claude'), cwd: path.join(userData, 'claude-cwd') });
  const coach = createCoach({ db, root: sessionsRoot, claude, emit, log });

  installPermissionHandlers(session.defaultSession, devServer);
  serveRenderer(rendererDir);
  serveMedia(sessionsRoot);
  registerIpc(
    makeHandlers({
      getStatus,
      setup: { start: runSetup, cancel: setupJob.cancel },
      claudeCode,
      settings: {
        get: () => {
          const { cameraOn, category, speechSecs, researchSecs } = settings.get(); // never the tool paths
          return { cameraOn, category, speechSecs, researchSecs };
        },
        set: (s) => void settings.update(s),
      },
      requestMedia: FAKE_MEDIA ? async () => true : requestMedia,
      sessions: openSessionStore(db, sessionsRoot),
      pipeline: createPipeline({ db, root: sessionsRoot, sidecar, log, emit, coach }),
      coach,
      openExternal: (url) => shell.openExternal(url),
    }),
    devServer,
    log,
  );
  app.on('will-quit', () => {
    setupJob.cancel(); // its uv or download process would otherwise outlive the app
    sidecar.close();
    db.close();
  });
  createAppWindow(devServer);
  // First launch (or any launch while something is missing): set up straight away. Nothing to do once installed.
  if (!FAKE_SIDECAR) runSetup().catch(() => {}); // logged; the Setup check shows what is missing and offers it again
});
