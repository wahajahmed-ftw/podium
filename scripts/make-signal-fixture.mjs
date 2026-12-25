#!/usr/bin/env node
// Writes tests/fixtures/<case>/signal.json: a synthetic stand-in for the sidecar's signal op, derived from the case's
// transcript (never a real voice). RMS frames (50 ms) are loud over words and quiet between them, except `mumbles`;
// f0 frames (10 ms) are voiced over words, swinging ±3 st, or ±0.3 st inside `flat`; `octaveErrors` frames read 2.2× too high.
// Run: node scripts/make-signal-fixture.mjs, then review the golden diff (UPDATE_GOLDEN=1 npx vitest run tests/analysis).
import { readFileSync, writeFileSync } from 'node:fs';

const CASES = {
  // A mumbled, untranscribed 1.5 s after "decision." (not a pause); a flat voice from "Then" to "worst."; two octave errors.
  'dashboards-flag': { mumbles: [[17_580, 19_080]], flat: [[19_080, 26_180]], octaveErrors: [[4800, 4820]] },
  'clean-good': { mumbles: [], flat: [], octaveErrors: [] },
};
const inside = (ms, spans) => spans.some(([s, e]) => ms >= s && ms < e);

for (const [name, { mumbles, flat, octaveErrors }] of Object.entries(CASES)) {
  const dir = new URL(`../tests/fixtures/${name}/`, import.meta.url);
  const words = JSON.parse(readFileSync(new URL('transcript.json', dir), 'utf8')).words.map((w) => [w.startMs, w.endMs]);
  const { durationMs } = JSON.parse(readFileSync(new URL('audio.json', dir), 'utf8'));
  const rms = Array.from({ length: Math.floor(durationMs / 50) }, (_, i) => {
    const t = i * 50 + 25;
    return inside(t, words) ? 0.12 : inside(t, mumbles) ? 0.08 : (3 + (i % 7) * 0.5) / 1000;
  });
  const f0 = Array.from({ length: Math.floor(durationMs / 10) + 1 }, (_, i) => {
    const t = i * 10;
    if (!inside(t, words)) return null;
    const swing = inside(t, flat) ? 0.3 : 3;
    const hz = 120 * 2 ** ((swing * Math.sin((2 * Math.PI * t) / 1700)) / 12);
    return Math.round((inside(t, octaveErrors) ? hz * 2.2 : hz) * 100) / 100;
  });
  writeFileSync(new URL('signal.json', dir), `${JSON.stringify({ rmsHopMs: 50, rms, f0HopMs: 10, f0 })}\n`);
  console.log(name, `${rms.length} RMS frames, ${f0.length} f0 frames`);
}
