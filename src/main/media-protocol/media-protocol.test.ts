import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));
const { mediaFile, parseRange } = await import('./media-protocol');

const ROOT = '/data/sessions';
const ID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';

describe('mediaFile', () => {
  it('maps media://session/<id>/recording.webm to that session folder', () => {
    expect(mediaFile(ROOT, `media://session/${ID}/recording.webm`)).toEqual({ file: path.join(ROOT, ID, 'recording.webm'), type: 'audio/webm' });
  });
  it('refuses other hosts, files not on the allowlist, bad ids and path tricks', () => {
    for (const url of [
      `media://other/${ID}/recording.webm`,
      `media://session/${ID}/recording.webm.part`,
      `media://session/${ID}/transcript.json`,
      `media://session/${ID}/audio.wav.tmp`,
      `media://session/${ID}/../../../etc/passwd`,
      `media://session/${ID}/..%2f..%2fsecret/recording.webm`,
      `media://session/..%2f..%2fetc/recording.webm`,
      `media://session/not-a-uuid/recording.webm`,
      `media://session/${ID}/x/recording.webm`,
      `media://session/${ID}`,
      'media://session/',
      'not a url',
    ]) {
      expect(mediaFile(ROOT, url), url).toBeNull();
    }
  });
});

describe('parseRange', () => {
  it('reads the byte ranges a media element asks for, clamped to the file', () => {
    expect(parseRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange('bytes=100-199', 1000)).toEqual({ start: 100, end: 199 });
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
  });
  it('serves the whole file when there is no range or one it does not understand', () => {
    for (const header of [null, '', 'bytes=-', 'items=0-1', 'bytes=0-1,5-6', 'bytes=abc']) expect(parseRange(header, 1000), String(header)).toBeNull();
  });
  it('answers 416 for a range outside the file', () => {
    for (const header of ['bytes=1000-', 'bytes=1000-1001', 'bytes=200-100', 'bytes=-0']) expect(parseRange(header, 1000), header).toBe('unsatisfiable');
    expect(parseRange('bytes=0-', 0)).toBe('unsatisfiable');
  });
});
