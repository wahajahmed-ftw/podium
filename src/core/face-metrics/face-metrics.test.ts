import { describe, expect, it } from 'vitest';
import { analyseFace, BLENDSHAPES, calibrate, eyeContact, eyeContactBand, faceMetrics, headPose, type FaceFeatures, type FaceFrame } from './face-metrics';

const rad = (deg: number) => (deg * Math.PI) / 180;
/** A rotation as MediaPipe gives it: 4×4, column-major. */
const columnMajor = (r: number[][]) => [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((row) => (row < 3 && c < 3 ? r[row][c] : row === c ? 1 : 0)));
const mul = (a: number[][], b: number[][]) => a.map((row) => [0, 1, 2].map((c) => row.reduce((s, v, k) => s + v * b[k][c], 0)));
const Ry = (d: number) => [[Math.cos(rad(d)), 0, Math.sin(rad(d))], [0, 1, 0], [-Math.sin(rad(d)), 0, Math.cos(rad(d))]];
const Rx = (d: number) => [[1, 0, 0], [0, Math.cos(rad(d)), -Math.sin(rad(d))], [0, Math.sin(rad(d)), Math.cos(rad(d))]];
const Rz = (d: number) => [[Math.cos(rad(d)), -Math.sin(rad(d)), 0], [Math.sin(rad(d)), Math.cos(rad(d)), 0], [0, 0, 1]];

describe('headPose from the transformation matrix', () => {
  it('reads the identity as facing straight ahead', () => {
    const p = headPose(columnMajor(Rz(0)));
    expect([p.yaw, p.pitch, p.roll].map((v) => v + 0)).toEqual([0, 0, 0]);
  });

  it('reads a 30° yaw as 30° yaw and nothing else', () => {
    const p = headPose(columnMajor(Ry(30)));
    expect(p.yaw).toBeCloseTo(30, 6);
    expect(p.pitch).toBeCloseTo(0, 6);
    expect(p.roll).toBeCloseTo(0, 6);
  });

  it('separates yaw, pitch and roll when all three turn (a row/column mix-up would swap them)', () => {
    const p = headPose(columnMajor(mul(mul(Ry(30), Rx(-20)), Rz(8))));
    expect(p.yaw).toBeCloseTo(30, 6);
    expect(p.pitch).toBeCloseTo(-20, 6);
    expect(p.roll).toBeCloseTo(8, 6);
  });

  it('ignores a uniform scale in the matrix', () => {
    const scaled = columnMajor(mul(Ry(10), Rx(25)).map((row) => row.map((v) => v * 1.8)));
    expect(headPose(scaled).pitch).toBeCloseTo(25, 6);
  });
});

const zeros = Object.fromEntries(BLENDSHAPES.map((n) => [n, 0])) as FaceFeatures['blendshapes'];
const face = (over: Partial<Omit<FaceFeatures, 'blendshapes'>> & { shapes?: Partial<FaceFeatures['blendshapes']> } = {}): FaceFeatures => {
  const { shapes, ...rest } = over;
  return { yaw: 0, pitch: 0, roll: 0, cx: 0.5, cy: 0.45, size: 0.35, ...rest, blendshapes: { ...zeros, ...shapes } };
};
const BASE = face({ yaw: 2, pitch: -3, shapes: { eyeLookDownLeft: 0.1 } });

describe('eye contact per frame (edges, against the baseline)', () => {
  it.each([
    ['yaw 11.9° off', face({ yaw: 13.9, pitch: -3 }), true],
    ['yaw 12° off', face({ yaw: 14, pitch: -3 }), false],
    ['yaw 12° off the other way', face({ yaw: -10, pitch: -3 }), false],
    ['pitch 9.9° off', face({ yaw: 2, pitch: 6.9 }), true],
    ['pitch 10° off', face({ yaw: 2, pitch: 7 }), false],
    ['a gaze blendshape 0.34 above its base', face({ yaw: 2, pitch: -3, shapes: { eyeLookDownLeft: 0.44 } }), true],
    ['a gaze blendshape 0.35 above its base', face({ yaw: 2, pitch: -3, shapes: { eyeLookDownLeft: 0.45 } }), false],
    ['another gaze blendshape 0.35 above its base', face({ yaw: 2, pitch: -3, shapes: { eyeLookOutRight: 0.35 } }), false],
    ['a gaze blendshape below its base', face({ yaw: 2, pitch: -3, shapes: { eyeLookDownLeft: 0 } }), true],
    ['no face', null, false],
  ])('%s → %s', (_, f, expected) => expect(eyeContact(f, BASE)).toBe(expected));
});

describe('calibration (the 3 s countdown)', () => {
  it('asks for a retry when under 70% of the frames had a face', () => {
    const faces = [...Array(69).fill(face()), ...Array(31).fill(null)];
    expect(calibrate(faces)).toEqual({ presentShare: 0.69, baseline: null });
    expect(calibrate([])).toEqual({ presentShare: 0, baseline: null });
  });

  it('at 70% takes each feature’s median over the frames with a face, so one wild frame does not move it', () => {
    const faces = [face({ yaw: 1 }), face({ yaw: 5 }), face({ yaw: 100, cy: 0.9 }), face({ yaw: 4, shapes: { mouthSmileLeft: 0.3 } }), ...Array(7).fill(face({ yaw: 3 }))];
    const { presentShare, baseline } = calibrate(faces);
    expect(presentShare).toBe(1);
    expect(baseline).toMatchObject({ yaw: 3, cy: 0.45, blendshapes: { mouthSmileLeft: 0 } });
    expect(calibrate([...Array(7).fill(face({ yaw: 6 })), null, null, null]).baseline?.yaw).toBe(6);
  });
});

/** Frames every `step` ms over [from, to). */
const frames = (from: number, to: number, f: FaceFeatures | null, step = 100): FaceFrame[] =>
  Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => ({ t: from + i * step, face: f }));
const file = (fs: FaceFrame[], baseline: FaceFeatures | null = BASE) => ({ delegate: 'GPU' as const, baseline, frames: fs });
const LOOKING = face({ yaw: 2, pitch: -3 });
const AWAY = face({ yaw: 30, pitch: -3 });

describe('face events', () => {
  it('a look-away counts from 1.0 s; 0.99 s is not one', () => {
    const fs = [...frames(0, 1000, LOOKING), ...frames(1000, 2000, AWAY), ...frames(2000, 3000, LOOKING), ...frames(3000, 3990, AWAY), ...frames(3990, 5000, LOOKING)];
    expect(analyseFace(file(fs)).lookAways).toEqual([{ startMs: 1000, endMs: 2000 }]);
  });

  it('a look-away still running at the end is kept', () => {
    expect(analyseFace(file([...frames(0, 1000, LOOKING), ...frames(1000, 2600, AWAY)])).lookAways).toEqual([{ startMs: 1000, endMs: 2500 }]);
  });

  it('losing the face for 1 s is a faceLost and, not facing the camera, a look-away too; 0.9 s is neither', () => {
    const fs = [...frames(0, 1000, LOOKING), ...frames(1000, 2000, null), ...frames(2000, 3000, LOOKING), ...frames(3000, 3900, null), ...frames(3900, 5000, LOOKING)];
    const a = analyseFace(file(fs));
    expect(a.faceLost).toEqual([{ startMs: 1000, endMs: 2000 }]);
    expect(a.lookAways).toEqual([{ startMs: 1000, endMs: 2000 }]);
  });

  it('a smile is a smile mean over 0.4 for at least 0.5 s', () => {
    const smiling = (v: number) => face({ yaw: 2, pitch: -3, shapes: { mouthSmileLeft: v, mouthSmileRight: v } });
    const fs = [
      ...frames(0, 1000, LOOKING),
      ...frames(1000, 1500, smiling(0.41)), // 0.5 s just over: one
      ...frames(1500, 2000, LOOKING),
      ...frames(2000, 3000, smiling(0.4)), // not over 0.4
      ...frames(3000, 3500, LOOKING),
      ...frames(3500, 3900, smiling(0.9)), // too short
      ...frames(3900, 4500, LOOKING),
    ];
    expect(analyseFace(file(fs)).smiles).toEqual([{ startMs: 1000, endMs: 1500 }]);
  });

  it('a head tilt is roll more than 10° from the baseline held for 3 s', () => {
    const tilted = face({ yaw: 2, pitch: -3, roll: 11 });
    const fs = [...frames(0, 1000, LOOKING), ...frames(1000, 4000, tilted), ...frames(4000, 5000, LOOKING), ...frames(5000, 7900, tilted), ...frames(7900, 9000, LOOKING)];
    expect(analyseFace(file(fs)).headTilts).toEqual([{ startMs: 1000, endMs: 4000 }]);
  });

  it('tags a look-away that overlaps a pause, and only that one; one after the last word is not counted', () => {
    const fs = [
      ...frames(0, 1000, LOOKING), ...frames(1000, 2500, AWAY), ...frames(2500, 4000, LOOKING), ...frames(4000, 5500, AWAY), ...frames(5500, 7000, LOOKING),
      ...frames(7000, 9000, AWAY), // reaching for Stop
    ];
    const words = [{ startMs: 0, endMs: 300 }, { startMs: 6000, endMs: 6900 }];
    const m = faceMetrics(analyseFace(file(fs)), words, [{ startMs: 2400, endMs: 3000 }, { startMs: 5500, endMs: 5800 }]);
    expect(m.lookAways).toEqual([
      { startMs: 1000, endMs: 2500, duringPause: true },
      { startMs: 4000, endMs: 5500, duringPause: false }, // the pause starts as they look back
    ]);
    expect(m.longestLookAwayMs).toBe(1500);
    expect(faceMetrics(analyseFace(file(fs)), words, null).lookAways.every((l) => !l.duringPause)).toBe(true);
  });
});

describe('per-second aggregates', () => {
  it('splits frames by second: face present and facing shares, and means over the frames with a face', () => {
    const fs = [
      ...frames(0, 500, LOOKING),
      ...frames(500, 1000, null),
      ...frames(1000, 1800, face({ yaw: 2, pitch: -3, shapes: { browInnerUp: 0.3 } })),
      ...frames(1800, 2000, face({ yaw: 22, pitch: -3, shapes: { browInnerUp: 0.3 } })),
    ];
    expect(analyseFace(file(fs)).perSecond).toEqual([
      { frames: 10, facePresentPct: 50, eyeContactPct: 50, yaw: 2, pitch: -3, roll: 0, smile: 0, brow: 0 },
      { frames: 10, facePresentPct: 100, eyeContactPct: 80, yaw: 6, pitch: -3, roll: 0, smile: 0, brow: 0.1 },
    ]);
  });

  it('eye contact % counts only the seconds that touch speaking time, weighted by frames', () => {
    const fs = [...frames(0, 1000, AWAY), ...frames(1000, 2000, LOOKING), ...frames(2000, 3000, AWAY, 50), ...frames(3000, 4000, AWAY)];
    // seconds 1 and 2: 10 facing of 30 frames
    expect(faceMetrics(analyseFace(file(fs)), [{ startMs: 1200, endMs: 1500 }, { startMs: 2200, endMs: 2999 }], []).eyeContactPct).toBe(33);
    expect(faceMetrics(analyseFace(file(fs)), [], []).eyeContactPct).toBe(20); // no words: the whole recording, 10 of 50
  });

  it('measures fps from the frame times', () => {
    expect(analyseFace(file(frames(0, 2000, LOOKING, 1000 / 15))).fps).toBe(15);
  });

  it('refuses a recording with no frames rather than reporting 0% eye contact', () => {
    expect(() => analyseFace(file([]))).toThrow('No camera frames');
  });
});

describe('bands', () => {
  it.each([
    [70, 'good'],
    [69, 'ok'],
    [50, 'ok'],
    [49, 'flag'],
  ] as const)('eye contact %i%% → %s', (pct, band) => expect(eyeContactBand(pct)).toBe(band));

  /** Yaw alternating ±amp around the baseline (SD = amp), pitch still: head movement = amp / 2. */
  const swaying = (amp: number) => frames(0, 2000, null).map((f, i) => ({ ...f, face: face({ yaw: 2 + (i % 2 ? amp : -amp), pitch: -3 }) }));
  it.each([
    [3.98, 'very-still'],
    [4, 'natural'],
    [16, 'natural'],
    [16.02, 'lots'],
  ] as const)('yaw swinging ±%f° → head movement %s', (amp, band) => expect(analyseFace(file(swaying(amp))).headMovement?.band).toBe(band));

  it.each([
    [0.02, 'low'],
    [0.1, 'natural'],
    [0.3, 'high'],
  ] as const)('smile swinging ±%f → expressiveness %s', (amp, band) => {
    const fs = frames(0, 2000, null).map((f, i) => ({ ...f, face: face({ shapes: { mouthSmileLeft: 0.4 + (i % 2 ? amp : -amp), mouthSmileRight: 0.4 + (i % 2 ? amp : -amp) } }) }));
    expect(analyseFace(file(fs)).expressiveness?.band).toBe(band);
  });

  it.each([
    [{ cx: 0.55, cy: 0.5 }, 'centred'],
    [{ cy: 0.6 }, 'low'],
    [{ cy: 0.3 }, 'high'],
    [{ cx: 0.62 }, 'left'], // unmirrored frames: moving to their left moves the face right in the image
    [{ cx: 0.38 }, 'right'],
    [{ size: 0.45 }, 'too-close'],
    [{ size: 0.27 }, 'too-far'],
  ] as const)('framing against calibration: %o → %s', (moved, expected) => {
    expect(analyseFace(file(frames(0, 2000, face({ yaw: 2, pitch: -3, ...moved })))).framing).toBe(expected);
  });

  it('without a calibration: framing is not judged, and facing is measured against looking straight ahead', () => {
    const a = analyseFace(file([...frames(0, 1000, face({ yaw: 3 })), ...frames(1000, 2100, face({ yaw: 15 }))], null));
    expect(a).toMatchObject({ calibrated: false, framing: null, lookAways: [{ startMs: 1000, endMs: 2000 }] });
  });
});
