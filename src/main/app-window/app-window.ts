import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, net, protocol, shell, type CustomScheme } from 'electron';
import { CAMERA_SETTINGS_URL, MIC_SETTINGS_URL } from '@shared/bridge-contract/bridge-contract';
import { APP_HOST } from '@main/security/security';

/** Registered before app ready: a standard, secure scheme, so the CSP's 'self' and fetch treat app:// like https. */
export const APP_SCHEME: CustomScheme = { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } };

/** The file an app:// URL names inside the renderer build, or null for another host, a bad encoding, or a path that escapes it. */
export function appFilePath(root: string, url: string): string | null {
  try {
    const u = new URL(url);
    if (u.host !== APP_HOST) return null;
    const file = path.join(root, decodeURIComponent(u.pathname));
    const rel = path.relative(root, file);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? file : null;
  } catch {
    return null;
  }
}

/** Production serves the renderer from app://speaking-coach, never from localhost. */
export function serveRenderer(root: string): void {
  protocol.handle('app', (request) => {
    const file = appFilePath(root, request.url);
    return file ? net.fetch(pathToFileURL(file).href) : new Response('Not found', { status: 404 });
  });
}

/** The one window: sandboxed, no Node, and it can never navigate away from its page or open another. */
export function createAppWindow(devServerUrl: string | undefined): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280, // the layouts are designed at 1280
    height: 820,
    minWidth: 900,
    minHeight: 640,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  const wc = win.webContents;
  const page = (url: string) => url.split('#')[0];
  // The only links that leave the app: the mic and camera panes of System Settings, opened by macOS, never in a window of ours.
  wc.setWindowOpenHandler(({ url }) => {
    if (url === MIC_SETTINGS_URL || url === CAMERA_SETTINGS_URL) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e) => {
    if (page(e.url) !== page(wc.getURL())) e.preventDefault();
  });
  win.once('ready-to-show', () => win.show());
  void win.loadURL(devServerUrl ? new URL('index.html', devServerUrl).href : `app://${APP_HOST}/index.html`);
  return win;
}
