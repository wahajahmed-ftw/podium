import { describe, expect, it, vi } from 'vitest';

const systemPreferences = vi.hoisted(() => ({
  getMediaAccessStatus: vi.fn((kind: string) => (kind === 'microphone' ? 'granted' : 'not-determined')),
  askForMediaAccess: vi.fn(async () => false),
}));
vi.mock('electron', () => ({ systemPreferences }));
const { mediaStatus, requestMedia } = await import('./media-access');

describe('mediaStatus', () => {
  it('reads camera and mic status from macOS without ever asking', () => {
    expect(mediaStatus('darwin')).toEqual({ camera: 'not-determined', mic: 'granted' });
    expect(systemPreferences.askForMediaAccess).not.toHaveBeenCalled();
  });
});

describe('on Windows, where there is no app-level prompt', () => {
  it('reports both granted and leaves asking to Chromium', async () => {
    systemPreferences.getMediaAccessStatus.mockClear();
    expect(mediaStatus('win32')).toEqual({ camera: 'granted', mic: 'granted' });
    expect(await requestMedia('microphone', 'win32')).toBe(true);
    expect(systemPreferences.getMediaAccessStatus).not.toHaveBeenCalled();
    expect(systemPreferences.askForMediaAccess).not.toHaveBeenCalled();
  });
});
