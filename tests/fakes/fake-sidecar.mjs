#!/usr/bin/env node
// Stands in for the Python sidecar in bridge and E2E tests (SPEAKING_COACH_FAKE_SIDECAR): same JSON-lines protocol, no model.
// decode writes FAKE_SIDECAR_DURATION_MS (default 60 s) of silent 16 kHz mono WAV; transcribe answers a fixture transcript
// after FAKE_SIDECAR_DELAY_MS (default 0), so a test can watch the Processing screen; signal answers the same case's synthetic
// signal.json (scripts/make-signal-fixture.mjs). A recording whose bytes are exactly "too-short" decodes as 4 s, so one test can
// have a too-short speech beside full ones.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const durationMs = Number(process.env.FAKE_SIDECAR_DURATION_MS ?? 60_000);
const delayMs = Number(process.env.FAKE_SIDECAR_DELAY_MS ?? 0);
const fixture = (file) => JSON.parse(readFileSync(new URL(`../fixtures/dashboards-flag/${file}`, import.meta.url), 'utf8'));
const transcript = fixture('transcript.json');
const signal = fixture('signal.json');

function silentWav(file, ms) {
  const bytes = Math.round(ms * 16) * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  writeFileSync(file, wav);
}

const ops = {
  health: () => ({ engine: 'fake-sidecar', model: 'fixture', backend: 'none', device: 'none', modelDownloaded: true, modelLoaded: false }),
  decode: ({ input, output }) => {
    if (!statSync(input, { throwIfNoEntry: false })?.size) throw new Error('The recording is empty, so there is no audio to analyse.');
    const ms = readFileSync(input, 'utf8') === 'too-short' ? 4_000 : durationMs;
    silentWav(output, ms);
    return { durationMs: ms };
  },
  transcribe: async () => (await new Promise((r) => setTimeout(r, delayMs)), transcript),
  signal: () => signal,
};

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { id, op, args } = JSON.parse(line);
  try {
    process.stdout.write(`${JSON.stringify({ id, ok: true, result: await ops[op](args) })}\n`);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ id, ok: false, error: err.message })}\n`);
  }
}
