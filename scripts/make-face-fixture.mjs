#!/usr/bin/env node
// Writes tests/fixtures/clean-good/face-frames.json: synthetic camera features at 15 fps (never a real face), shaped like
// what the renderer saves. Sitting lower than at calibration all along (framing "low"); a turn of the head across the
// first pause (a look-away during a pause); eyes down from 7.5 s to 14.5 s, mid-sentence (reading notes: eye contact
// falls under 50%); a smile at 0.5–1.4 s; the face lost at 16–17.5 s and a head tilt at 20–24 s, both after the speech.
// Run: node scripts/make-face-fixture.mjs, then review the golden diff (UPDATE_GOLDEN=1 npx vitest run tests/analysis).
import { writeFileSync } from 'node:fs';

const GAZE = ['eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeLookDownLeft', 'eyeLookDownRight'];
const r = (v, places = 3) => Math.round(v * 10 ** places) / 10 ** places;
const between = (t, from, to) => t >= from && t < to;

const baseline = {
  yaw: 2,
  pitch: -3,
  roll: 1,
  blendshapes: { ...Object.fromEntries(GAZE.map((g) => [g, 0.05])), mouthSmileLeft: 0.05, mouthSmileRight: 0.05, browInnerUp: 0.1, browOuterUpLeft: 0.1, browOuterUpRight: 0.1 },
  cx: 0.5,
  cy: 0.45,
  size: 0.35,
};

const frames = Array.from({ length: 30 * 15 }, (_, i) => {
  const t = Math.round((i * 1000) / 15);
  if (between(t, 16_000, 17_500)) return { t, face: null };
  const down = between(t, 7500, 14_500) ? 0.6 : 0.05;
  const smile = between(t, 500, 1400) ? 0.6 : 0.05 + 0.04 * Math.sin(t / 700);
  return {
    t,
    face: {
      yaw: r(2 + 3 * Math.sin((2 * Math.PI * t) / 4000) + (between(t, 3000, 4200) ? 25 : 0), 1),
      pitch: r(-3 + 2 * Math.sin((2 * Math.PI * t) / 3000), 1),
      roll: r(1 + (between(t, 20_000, 24_000) ? 14 : 0) + Math.sin(t / 900), 1),
      blendshapes: {
        ...Object.fromEntries(GAZE.map((g) => [g, g.startsWith('eyeLookDown') ? down : 0.05])),
        mouthSmileLeft: r(smile),
        mouthSmileRight: r(smile),
        browInnerUp: r(0.1 + 0.05 * Math.sin(t / 500)),
        browOuterUpLeft: 0.1,
        browOuterUpRight: 0.1,
      },
      cx: r(0.5 + 0.01 * Math.sin(t / 1300)),
      cy: 0.6,
      size: 0.35,
    },
  };
});

writeFileSync(new URL('../tests/fixtures/clean-good/face-frames.json', import.meta.url), `${JSON.stringify({ delegate: 'GPU', baseline, frames })}\n`);
