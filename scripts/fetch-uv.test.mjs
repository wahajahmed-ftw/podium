import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchUv, UV_VERSION } from './fetch-uv.mjs';

describe('fetchUv', () => {
  it('refuses an archive whose SHA-256 is not the pinned one, and unpacks nothing', async () => {
    const dest = mkdtempSync(path.join(tmpdir(), 'fetch-uv-'));
    await expect(fetchUv('darwin-arm64', { dest, download: async () => Buffer.from('tampered') })).rejects.toThrow(/SHA-256 is .*, expected/);
    expect(existsSync(path.join(dest, 'darwin-arm64'))).toBe(false);
  });
  it('downloads again when the unpacked uv is another version, and not when it is the pinned one', async () => {
    const dest = mkdtempSync(path.join(tmpdir(), 'fetch-uv-'));
    mkdirSync(path.join(dest, 'win32-x64'));
    writeFileSync(path.join(dest, 'win32-x64', 'uv.exe'), '');
    const urls = [];
    const download = async (url) => (urls.push(url), Buffer.from('x'));
    writeFileSync(path.join(dest, 'win32-x64', 'VERSION'), '0.0.1');
    await expect(fetchUv('win32-x64', { dest, download })).rejects.toThrow(/SHA-256/);
    expect(urls).toEqual([`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-pc-windows-msvc.zip`]);
    writeFileSync(path.join(dest, 'win32-x64', 'VERSION'), UV_VERSION);
    expect(await fetchUv('win32-x64', { dest, download })).toBe(path.join(dest, 'win32-x64', 'uv.exe'));
    expect(urls).toHaveLength(1);
  });
});
