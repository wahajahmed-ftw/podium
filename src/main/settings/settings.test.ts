import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openSettings } from './settings';

const tempFile = () => path.join(mkdtempSync(path.join(tmpdir(), 'coach-settings-')), 'settings.json');
const quiet = { warn: vi.fn() };
const DEFAULTS = { cameraOn: false, category: 'mix', speechSecs: { 'off-the-cuff': 60, 'deep-research': 60 }, researchSecs: 600, toolPaths: {} };

describe('openSettings', () => {
  it('starts with the camera off, Mix, 1 min speeches, 10 min research and no tool paths', () => {
    expect(openSettings(tempFile(), quiet).get()).toEqual(DEFAULTS);
  });
  it('a file from before topics keeps its values and gains the new defaults', () => {
    const file = tempFile();
    writeFileSync(file, JSON.stringify({ cameraOn: true, toolPaths: { uv: '/b/uv' } }));
    expect(openSettings(file, quiet).get()).toEqual({ ...DEFAULTS, cameraOn: true, toolPaths: { uv: '/b/uv' } });
  });
  it('persists an update, and a reopen reads it back', () => {
    const file = tempFile();
    openSettings(file, quiet).update({ cameraOn: true, toolPaths: { claude: '/b/claude' } });
    expect(openSettings(file, quiet).get()).toEqual({ ...DEFAULTS, cameraOn: true, toolPaths: { claude: '/b/claude' } });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...DEFAULTS, cameraOn: true, toolPaths: { claude: '/b/claude' } });
  });
  it('falls back to defaults, with a warning, when the file is corrupt or the wrong shape', () => {
    for (const text of ['{not json', '[]', '{"cameraOn":"yes"}']) {
      const file = tempFile();
      writeFileSync(file, text);
      const log = { warn: vi.fn() };
      expect(openSettings(file, log).get()).toEqual(DEFAULTS);
      expect(log.warn).toHaveBeenCalledOnce();
    }
  });
  it('rejects an invalid update and keeps what was saved', () => {
    const file = tempFile();
    const s = openSettings(file, quiet);
    s.update({ cameraOn: true });
    expect(() => s.update({ cameraOn: 'no' as unknown as boolean })).toThrow();
    expect(s.get().cameraOn).toBe(true);
    expect(openSettings(file, quiet).get().cameraOn).toBe(true);
  });
});
