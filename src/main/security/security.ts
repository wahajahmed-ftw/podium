import type { IpcMainInvokeEvent, Session } from 'electron';

/** The renderer's origin in production: app://speaking-coach (served by app-window, never localhost). */
export const APP_HOST = 'speaking-coach';

/** The app's own page: app://speaking-coach, or (unpackaged only, when given) the Vite dev server's origin. */
export function isAppUrl(url: string | null | undefined, devServerUrl: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol === 'app:') return u.host === APP_HOST;
    return devServerUrl !== undefined && u.origin === new URL(devServerUrl).origin;
  } catch {
    return false;
  }
}

/** Only camera/mic ('media'), and only for the app's own page. */
export const allowPermission = (permission: string, url: string | undefined, devServerUrl: string | undefined): boolean =>
  permission === 'media' && isAppUrl(url, devServerUrl);

export function installPermissionHandlers(session: Session, devServerUrl: string | undefined): void {
  session.setPermissionRequestHandler((_wc, permission, callback, details) => callback(allowPermission(permission, details.requestingUrl, devServerUrl)));
  session.setPermissionCheckHandler((_wc, permission, origin) => allowPermission(permission, origin, devServerUrl));
}

/** IPC is answered only for the app page's main frame: the window loads no subframes, so one asking is not ours. */
export const isTrustedSender = (event: IpcMainInvokeEvent, devServerUrl: string | undefined): boolean =>
  !!event.senderFrame && event.senderFrame === event.sender.mainFrame && isAppUrl(event.senderFrame.url, devServerUrl);
