#!/usr/bin/env node
// Downloads the pinned uv the packaged app ships (Contents/Resources/bin), checks its SHA-256, and unpacks it into
// build/bin/<platform>-<arch>/ (gitignored). forge.config.mts calls it at package time for the target; safe to re-run.
// Usage: node scripts/fetch-uv.mjs [darwin-arm64] [win32-x64]   (no argument: both)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const UV_VERSION = '0.13.8';
// From the release's <asset>.sha256 files. Bump UV_VERSION and these together.
const TARGETS = {
  'darwin-arm64': { asset: 'uv-aarch64-apple-darwin.tar.gz', sha256: '6b71028a6b904f2ae3340ef52e595512de807d06c0a20eaef2f692581b246558', bin: 'uv' },
  'win32-x64': { asset: 'uv-x86_64-pc-windows-msvc.zip', sha256: '529e78a9cec6cd7e3e014f7ecd8bda0c113969d4ed0f2efeedb85c30943325b8', bin: 'uv.exe' },
};
const BUILD_BIN = fileURLToPath(new URL('../build/bin/', import.meta.url));

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function httpGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Returns the path of the verified uv for `target`, downloading it only when the pinned version isn't there yet. */
export async function fetchUv(target, { dest = BUILD_BIN, download = httpGet } = {}) {
  const spec = TARGETS[target];
  if (!spec) throw new Error(`No uv build for ${target}; Podium ships for ${Object.keys(TARGETS).join(', ')}.`);
  const dir = path.join(dest, target);
  const bin = path.join(dir, spec.bin);
  const stamp = path.join(dir, 'VERSION');
  if (existsSync(bin) && existsSync(stamp) && readFileSync(stamp, 'utf8') === UV_VERSION) return bin;

  const archive = await download(`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${spec.asset}`);
  const got = sha256(archive);
  if (got !== spec.sha256) throw new Error(`${spec.asset}: SHA-256 is ${got}, expected ${spec.sha256}. Not unpacked.`);
  const work = mkdtempSync(path.join(tmpdir(), 'podium-uv-'));
  try {
    writeFileSync(path.join(work, spec.asset), archive);
    // bsdtar unpacks both .tar.gz and .zip, and ships with macOS and Windows 10+. On Windows name it outright: a Git Bash PATH
    // finds GNU tar first, which can't read a .zip.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', spec.asset], { cwd: work });
    // The tarball nests uv in a folder named after the asset; the zip has it at the top.
    const unpacked = [path.join(work, spec.asset.replace(/\.(tar\.gz|zip)$/, ''), spec.bin), path.join(work, spec.bin)].find(existsSync);
    if (!unpacked) throw new Error(`${spec.asset} has no ${spec.bin} in it.`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    copyFileSync(unpacked, bin);
    writeFileSync(stamp, UV_VERSION);
    return bin;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const target of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(TARGETS)) console.log(`uv ${UV_VERSION} (${target}): ${await fetchUv(target)}`);
}
