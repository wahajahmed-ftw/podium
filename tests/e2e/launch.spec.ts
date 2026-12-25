import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { Bridge } from '@shared/bridge-contract/bridge-contract';

declare const window: { bridge: Bridge; require?: unknown };

test('the app launches and the Setup check shows a status for each item', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'coach-e2e-'));
  // ELECTRON_RUN_AS_NODE leaks in from editor terminals (VS Code sets it) and would start plain Node instead of the app.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string>;
  // The fake sidecar answers health like the real one, without needing the Python env or the model.
  const sidecar = path.join(__dirname, '..', 'fakes', 'fake-sidecar.mjs');
  const app = await electron.launch({ args: ['.'], env: { ...env, SPEAKING_COACH_USER_DATA: userData, SPEAKING_COACH_FAKE_SIDECAR: sidecar } });
  try {
    const page = await app.firstWindow();
    await expect(page).toHaveURL('app://speaking-coach/index.html');
    await page.getByRole('button', { name: 'Setup' }).click();

    const items = page.getByRole('listitem');
    await expect(items.locator('.name')).toHaveText(['Claude', 'uv', 'Transcriber', 'Transcription model', 'Face tracking files', 'Microphone', 'Camera']);
    await expect(items.locator('.state')).toHaveText(Array(7).fill(/^(Ready|Not ready|Not asked yet)$/));
    await expect(items.filter({ hasText: 'Face tracking files' }).locator('.state')).toHaveText('Ready'); // bundled into the build
    for (const detail of await items.locator('.detail').allTextContents()) expect(detail).not.toBe('');

    // Sandboxed: no Node in the page, and the CSP stops any remote connection.
    expect(await page.evaluate(() => typeof window.require)).toBe('undefined');
    const violated = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective));
          fetch('https://example.com').catch(() => {});
        }),
    );
    expect(violated).toBe('connect-src');

    // The bridge round-trips through main: a valid settings.set persists, a bad one is refused.
    const valid = { cameraOn: true, category: 'history', speechSecs: { 'off-the-cuff': 120, 'deep-research': 60 }, researchSecs: 900 } as const;
    expect(await page.evaluate((s) => window.bridge.invoke('settings.set', s), valid)).toEqual(valid);
    const refused = await page.evaluate(() =>
      window.bridge.invoke('settings.set', { cameraOn: true, category: 'mix', speechSecs: { 'off-the-cuff': 60, 'deep-research': 60 }, researchSecs: 600, toolPaths: { claude: '/tmp/evil' } } as never).then(() => 'accepted', (e: Error) => e.message),
    );
    expect(refused).toMatch(/Invalid request/);
    const saved = JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8'));
    expect(saved).toMatchObject(valid);
    expect(saved.toolPaths.claude).not.toBe('/tmp/evil');

    expect(readFileSync(path.join(userData, 'logs', 'main.log'), 'utf8')).toMatch(/ info status /);
  } finally {
    await app.close();
  }
});
