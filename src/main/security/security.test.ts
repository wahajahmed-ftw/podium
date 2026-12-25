import { describe, expect, it } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { allowPermission, isAppUrl, isTrustedSender } from './security';

const DEV = 'http://localhost:5173';

describe('isAppUrl', () => {
  it('trusts the app:// page and its origin', () => {
    expect(isAppUrl('app://speaking-coach/index.html', undefined)).toBe(true);
    expect(isAppUrl('app://speaking-coach', undefined)).toBe(true);
  });
  it('trusts the Vite dev server only when one is given', () => {
    expect(isAppUrl('http://localhost:5173/index.html', DEV)).toBe(true);
    expect(isAppUrl('http://localhost:5173/index.html', undefined)).toBe(false);
    expect(isAppUrl('http://localhost:5174/', DEV)).toBe(false);
  });
  it('refuses other hosts, schemes, files and junk', () => {
    for (const url of ['app://other/index.html', 'https://speaking-coach/', 'file:///Users/w/x.html', 'about:blank', 'data:text/html,hi', 'not a url', '', null, undefined]) {
      expect(isAppUrl(url, DEV)).toBe(false);
    }
  });
});

describe('allowPermission', () => {
  it('allows only media, and only for the app', () => {
    expect(allowPermission('media', 'app://speaking-coach/index.html', undefined)).toBe(true);
    expect(allowPermission('media', 'https://evil.example/', undefined)).toBe(false);
    for (const p of ['geolocation', 'notifications', 'clipboard-read', 'openExternal', 'display-capture']) {
      expect(allowPermission(p, 'app://speaking-coach/index.html', undefined)).toBe(false);
    }
  });
});

describe('isTrustedSender', () => {
  // Only senderFrame.url and sender.mainFrame are read.
  const event = (senderFrame: { url: string } | null, mainFrame: object | null = senderFrame) =>
    ({ senderFrame, sender: { mainFrame } }) as unknown as IpcMainInvokeEvent;
  const app = { url: 'app://speaking-coach/index.html' };

  it('trusts the app page’s main frame', () => {
    expect(isTrustedSender(event(app), undefined)).toBe(true);
  });
  it('refuses a subframe, a missing frame and a foreign page', () => {
    expect(isTrustedSender(event({ url: app.url }, app), undefined)).toBe(false);
    expect(isTrustedSender(event(null, app), undefined)).toBe(false);
    expect(isTrustedSender(event({ url: 'https://evil.example/' }), undefined)).toBe(false);
  });
});
