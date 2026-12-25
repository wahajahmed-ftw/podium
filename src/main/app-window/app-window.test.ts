import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));
const { appFilePath } = await import('./app-window');

const ROOT = '/app/.vite/renderer/main_window';

describe('appFilePath', () => {
  it('maps an app:// URL to the file under the renderer folder', () => {
    expect(appFilePath(ROOT, 'app://speaking-coach/index.html')).toBe(path.join(ROOT, 'index.html'));
    expect(appFilePath(ROOT, 'app://speaking-coach/assets/main-abc.js?v=1')).toBe(path.join(ROOT, 'assets', 'main-abc.js'));
  });
  it('keeps plain and encoded dot segments inside the folder (the URL parser clamps them at the root)', () => {
    expect(appFilePath(ROOT, 'app://speaking-coach/../../../etc/passwd')).toBe(path.join(ROOT, 'etc', 'passwd'));
    expect(appFilePath(ROOT, 'app://speaking-coach/%2e%2e/%2e%2e/etc/passwd')).toBe(path.join(ROOT, 'etc', 'passwd'));
  });
  it('refuses encoded slashes that would leave the folder, the folder itself, other hosts and bad encodings', () => {
    for (const url of [
      'app://speaking-coach/assets/..%2f..%2f..%2f..%2f..%2fetc%2fpasswd',
      'app://speaking-coach/%2e%2e%2f%2e%2e%2fsecret',
      'app://speaking-coach/',
      'app://other/index.html',
      'app://speaking-coach/%E0%A4%A',
    ]) {
      expect(appFilePath(ROOT, url)).toBeNull();
    }
  });
});
