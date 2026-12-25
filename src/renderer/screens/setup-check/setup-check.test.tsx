import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppStatus } from '@shared/bridge-contract/bridge-contract';
import { SetupList, setupRows, type Row } from './setup-check';

const STATUS: AppStatus = {
  claude: { ok: true, path: '/n/bin/claude' },
  sidecar: {
    ok: false,
    reason: 'Not installed yet.',
    uv: { ok: true, path: '/opt/homebrew/bin/uv' },
    env: { ok: false, reason: 'Not installed yet.' },
    model: { ok: false, reason: 'Needs the transcriber set up first.' },
  },
  faceFiles: { ok: false, reason: 'Missing face_landmarker.task.' },
  media: { camera: 'not-determined', mic: 'denied' },
};

describe('setupRows', () => {
  it('gives each item a state and a plain detail', () => {
    expect(setupRows(STATUS)).toEqual([
      { name: 'Claude', state: 'ready', detail: '/n/bin/claude' },
      { name: 'uv', state: 'ready', detail: '/opt/homebrew/bin/uv' },
      { name: 'Transcriber', state: 'not-ready', detail: 'Not installed yet.', action: { label: 'Set up transcriber' } },
      { name: 'Transcription model', state: 'not-ready', detail: 'Needs the transcriber set up first.' },
      { name: 'Face tracking files', state: 'not-ready', detail: 'Missing face_landmarker.task.' },
      { name: 'Microphone', state: 'not-ready', detail: 'Blocked. Allow Podium in System Settings › Privacy & Security › Microphone.' },
      { name: 'Camera', state: 'not-asked', detail: 'Optional. macOS asks only when you turn the camera on.' },
    ]);
  });
  it('treats a granted mic as ready and a not-yet-asked one as not asked', () => {
    const rows = setupRows({ ...STATUS, media: { camera: 'granted', mic: 'not-determined' } });
    expect(rows[5]).toMatchObject({ state: 'not-asked', detail: 'macOS asks the first time you record.' });
    expect(rows[6]).toMatchObject({ state: 'ready', detail: 'Allowed' });
  });
  it('says the transcription model is downloaded, and which one', () => {
    const rows = setupRows({ ...STATUS, sidecar: { ...STATUS.sidecar, model: { ok: true, path: 'nyralabs/CrisperWhisper2.0_medium' } } });
    expect(rows[3]).toEqual({ name: 'Transcription model', state: 'ready', detail: 'Downloaded (nyralabs/CrisperWhisper2.0_medium)' });
  });
  it('offers each one-time install only once what it needs is there', () => {
    const sidecar = (env: boolean, model = false) => ({
      ...STATUS.sidecar,
      env: env ? { ok: true, path: '/env' } : { ok: false, reason: 'Not installed yet.' },
      model: model ? { ok: true, path: 'm' } : { ok: false, reason: 'Not downloaded yet.' },
    });
    const actions = (s: AppStatus) => setupRows(s).flatMap((r) => (r.action ? [r.name] : []));
    expect(actions({ ...STATUS, sidecar: sidecar(false) })).toEqual(['Transcriber']); // the model can't be checked before the environment exists
    expect(actions({ ...STATUS, sidecar: sidecar(true) })).toEqual(['Transcription model']);
    expect(actions({ ...STATUS, sidecar: sidecar(true, true) })).toEqual([]);
    expect(actions({ ...STATUS, sidecar: { ...sidecar(false), uv: { ok: false, reason: 'uv not found.' } } })).toEqual([]); // install uv first
  });
});

describe('SetupList', () => {
  it('shows each state in words, not colour alone', () => {
    const html = renderToStaticMarkup(<SetupList rows={setupRows(STATUS)} />);
    expect(html.match(/<li/g)).toHaveLength(7);
    for (const word of ['Ready', 'Not ready', 'Not asked yet']) expect(html).toContain(word);
  });
  it("shows the running setup's progress and latest output line and blocks starting another; a failure stays on its row", () => {
    const rows: Row[] = [
      { name: 'Transcriber', state: 'not-ready', detail: 'x', action: { label: 'Set up transcriber' } },
      { name: 'Transcription model', state: 'not-ready', detail: 'y', action: { label: 'Download model' } },
    ];
    const onAction = () => {};
    const running = renderToStaticMarkup(<SetupList rows={rows} actions={{ running: { name: 'Transcriber', fraction: 0.376, line: 'Prepared 12 packages' }, onAction }} />);
    expect(running.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(running).toContain('Working…');
    expect(running).toMatch(/role="status">37% · Prepared 12 packages</);
    const failed = renderToStaticMarkup(<SetupList rows={rows} actions={{ failed: { name: 'Transcription model', message: 'uv run failed (exit 1).' }, onAction }} />);
    expect(failed).not.toContain('disabled');
    expect(failed).toMatch(/Download model<\/button><span role="alert">uv run failed \(exit 1\)\.</);
  });
});
