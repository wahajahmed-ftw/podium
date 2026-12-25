import { z } from 'zod';
import type { Band } from '../fillers/fillers';
import { FACE } from '../thresholds/thresholds';

/** The camera features kept per frame. Landmarks and images never leave the worker. */
export const GAZE = [
  'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeLookDownLeft', 'eyeLookDownRight',
] as const;
export const BLENDSHAPES = [...GAZE, 'mouthSmileLeft', 'mouthSmileRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight'] as const;

const Deg = z.number().min(-180).max(180);
/** One frame's features: head angles (°), the blendshapes above (0–1) and the face box (centre and larger side, as frame fractions). */
export const FaceFeatures = z.strictObject({
  yaw: Deg,
  pitch: Deg,
  roll: Deg,
  blendshapes: z.record(z.enum(BLENDSHAPES), z.number().min(0).max(1)),
  cx: z.number().min(-1).max(2),
  cy: z.number().min(-1).max(2),
  size: z.number().min(0).max(2),
});
export type FaceFeatures = z.infer<typeof FaceFeatures>;
/** t: ms since t0 on the page clock; face null when no face was found. */
export interface FaceFrame {
  t: number;
  face: FaceFeatures | null;
}
export type Delegate = 'GPU' | 'CPU';
/** What the renderer saves (face-frames.json): the calibration baseline (null if they went on without one) and every frame. */
export interface FaceFile {
  delegate: Delegate;
  baseline: FaceFeatures | null;
  frames: FaceFrame[];
}

const DEG = 180 / Math.PI;
const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));

/**
 * Yaw, pitch and roll (°) from MediaPipe's 4×4 facial transformation matrix (column-major), as R = Ry(yaw)·Rx(pitch)·Rz(roll).
 * Row 1 is divided by its length first, so a uniform scale in the matrix doesn't bend the pitch.
 */
export function headPose(m: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  const r = (row: number, col: number) => m[col * 4 + row];
  const scale = Math.hypot(r(1, 0), r(1, 1), r(1, 2)) || 1;
  return {
    yaw: Math.atan2(r(0, 2), r(2, 2)) * DEG,
    pitch: Math.asin(clamp1(-r(1, 2) / scale)) * DEG,
    roll: Math.atan2(r(1, 0), r(1, 1)) * DEG,
  };
}

/** The part of a FaceLandmarker result the features come from. */
export interface LandmarkerResult {
  faceLandmarks: { x: number; y: number }[][];
  faceBlendshapes?: { categories: { categoryName: string; score: number }[] }[];
  facialTransformationMatrixes?: { data: ArrayLike<number> }[];
}
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** One frame's features, or null when no face was found. Runs in the worker; only these numbers are posted back. */
export function frameFeatures(result: LandmarkerResult): FaceFeatures | null {
  const points = result.faceLandmarks[0];
  const matrix = result.facialTransformationMatrixes?.[0];
  const shapes = result.faceBlendshapes?.[0];
  if (!points?.length || !matrix || !shapes) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const score = new Map(shapes.categories.map((c) => [c.categoryName, c.score]));
  const pose = headPose(matrix.data);
  return {
    yaw: round(pose.yaw, 1),
    pitch: round(pose.pitch, 1),
    roll: round(pose.roll, 1),
    blendshapes: Object.fromEntries(BLENDSHAPES.map((n) => [n, round(score.get(n) ?? 0, 3)])) as FaceFeatures['blendshapes'],
    cx: round((x0 + x1) / 2, 3),
    cy: round((y0 + y1) / 2, 3),
    size: round(Math.max(x1 - x0, y1 - y0), 3),
  };
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const sd = (values: number[]) => {
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
};

/** The countdown's frames → the baseline (the median of each feature), or null when under 70% of them had a face. */
export function calibrate(faces: (FaceFeatures | null)[]): { presentShare: number; baseline: FaceFeatures | null } {
  const present = faces.filter((f): f is FaceFeatures => f !== null);
  const presentShare = faces.length ? present.length / faces.length : 0;
  if (presentShare < FACE.calibrationMinPresent) return { presentShare, baseline: null };
  const med = (pick: (f: FaceFeatures) => number) => median(present.map(pick));
  return {
    presentShare,
    baseline: {
      yaw: med((f) => f.yaw),
      pitch: med((f) => f.pitch),
      roll: med((f) => f.roll),
      blendshapes: Object.fromEntries(BLENDSHAPES.map((n) => [n, med((f) => f.blendshapes[n])])) as FaceFeatures['blendshapes'],
      cx: med((f) => f.cx),
      cy: med((f) => f.cy),
      size: med((f) => f.size),
    },
  };
}

/** Looking straight at the lens with a neutral face: the stand-in when they went on without calibrating. Framing needs a real one. */
const NEUTRAL: FaceFeatures = { yaw: 0, pitch: 0, roll: 0, blendshapes: Object.fromEntries(BLENDSHAPES.map((n) => [n, 0])) as FaceFeatures['blendshapes'], cx: 0.5, cy: 0.5, size: 0 };

/** Facing the camera (a head-and-gaze proxy): no face is never eye contact. */
export const eyeContact = (face: FaceFeatures | null, base: FaceFeatures): boolean =>
  !!face &&
  Math.abs(face.yaw - base.yaw) < FACE.contactYawDeg &&
  Math.abs(face.pitch - base.pitch) < FACE.contactPitchDeg &&
  GAZE.every((g) => face.blendshapes[g] - base.blendshapes[g] < FACE.contactGazeAbove);

const smile = (f: FaceFeatures) => (f.blendshapes.mouthSmileLeft + f.blendshapes.mouthSmileRight) / 2;
const brow = (f: FaceFeatures) => (f.blendshapes.browInnerUp + f.blendshapes.browOuterUpLeft + f.blendshapes.browOuterUpRight) / 3;

export interface Span {
  startMs: number;
  endMs: number;
}
/** Runs of consecutive frames passing `test`, at least `minMs` long. A run ends at the next frame's time (or the last frame's). */
function runs(frames: FaceFrame[], test: (f: FaceFrame) => boolean, minMs: number): Span[] {
  const out: Span[] = [];
  let start: number | undefined;
  const close = (endMs: number) => {
    if (start !== undefined && endMs - start >= minMs) out.push({ startMs: start, endMs });
    start = undefined;
  };
  for (const f of frames) {
    if (!test(f)) close(f.t);
    else start ??= f.t;
  }
  close(frames.at(-1)!.t);
  return out;
}

export type HeadMovementBand = 'very-still' | 'natural' | 'lots';
export type ExpressivenessBand = 'low' | 'natural' | 'high';
export type Framing = 'centred' | 'left' | 'right' | 'low' | 'high' | 'too-close' | 'too-far';
/** One second of the recording (face.json): means over the frames with a face; null when none had one. */
export interface FaceSecond {
  frames: number;
  facePresentPct: number;
  eyeContactPct: number;
  yaw: number | null;
  pitch: number | null;
  roll: number | null;
  smile: number | null;
  /** Mean brow raise (inner and outer) above the baseline. */
  brow: number | null;
}
/** face.json: the face stage's output, everything that needs only the frames. */
export interface FaceAnalysis {
  delegate: Delegate;
  calibrated: boolean;
  fps: number;
  perSecond: FaceSecond[];
  lookAways: Span[];
  faceLost: Span[];
  smiles: Span[];
  headTilts: Span[];
  headMovement: { sdDeg: number; band: HeadMovementBand } | null;
  expressiveness: { sd: number; band: ExpressivenessBand } | null;
  framing: Framing | null;
}

/** Where the face sat during the speech against where it was at calibration. x grows to their left (the frames are unmirrored). */
function framing(faces: FaceFeatures[], base: FaceFeatures): Framing {
  const ratio = median(faces.map((f) => f.size)) / base.size;
  if (ratio > FACE.tooCloseRatio) return 'too-close';
  if (ratio < FACE.tooFarRatio) return 'too-far';
  const [dx, dy] = [median(faces.map((f) => f.cx)) - base.cx, median(faces.map((f) => f.cy)) - base.cy];
  if (Math.max(Math.abs(dx), Math.abs(dy)) <= FACE.framingShift) return 'centred';
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'left' : 'right';
  return dy > 0 ? 'low' : 'high';
}

/** The face stage: per-second aggregates, events and the whole-speech measures, from the frames alone. */
export function analyseFace({ delegate, baseline, frames }: FaceFile): FaceAnalysis {
  if (!frames.length) throw new Error('No camera frames were recorded.');
  const base = baseline ?? NEUTRAL;
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  const faces = sorted.flatMap((f) => (f.face ? [f.face] : []));
  const contact = (f: FaceFrame) => eyeContact(f.face, base);

  const bySecond = Array.from({ length: Math.floor(sorted.at(-1)!.t / 1000) + 1 }, (): FaceFrame[] => []);
  for (const f of sorted) bySecond[Math.floor(f.t / 1000)].push(f);
  const avg = (fs: FaceFeatures[], pick: (f: FaceFeatures) => number) => (fs.length ? round(mean(fs.map(pick)), 3) : null);
  const seconds = bySecond.map((fs): FaceSecond => {
    const present = fs.flatMap((f) => (f.face ? [f.face] : []));
    const pct = (n: number) => (fs.length ? round((100 * n) / fs.length, 1) : 0);
    return {
      frames: fs.length,
      facePresentPct: pct(present.length),
      eyeContactPct: pct(fs.filter(contact).length),
      yaw: avg(present, (f) => f.yaw),
      pitch: avg(present, (f) => f.pitch),
      roll: avg(present, (f) => f.roll),
      smile: avg(present, smile),
      brow: avg(present, (f) => brow(f) - brow(base)),
    };
  });

  const spanMs = sorted.at(-1)!.t - sorted[0].t;
  const movement = faces.length > 1 ? (sd(faces.map((f) => f.yaw)) + sd(faces.map((f) => f.pitch))) / 2 : null;
  const expressive = faces.length > 1 ? sd(faces.map(smile)) + sd(faces.map(brow)) : null;
  return {
    delegate,
    calibrated: baseline !== null,
    fps: spanMs > 0 ? round(((sorted.length - 1) * 1000) / spanMs, 1) : 0,
    perSecond: seconds,
    lookAways: runs(sorted, (f) => !contact(f), FACE.lookAwayMinMs),
    faceLost: runs(sorted, (f) => !f.face, FACE.faceLostMinMs),
    smiles: runs(sorted, (f) => !!f.face && smile(f.face) > FACE.smileAbove, FACE.smileMinMs),
    headTilts: runs(sorted, (f) => !!f.face && Math.abs(f.face.roll - base.roll) > FACE.tiltDeg, FACE.tiltMinMs),
    headMovement:
      movement === null
        ? null
        : { sdDeg: round(movement, 2), band: movement < FACE.stillBelowDeg ? 'very-still' : movement <= FACE.busyAboveDeg ? 'natural' : 'lots' },
    expressiveness:
      expressive === null
        ? null
        : {
            sd: round(expressive, 3),
            band: expressive < FACE.expressiveLowBelow ? 'low' : expressive <= FACE.expressiveHighAbove ? 'natural' : 'high',
          },
    framing: baseline && faces.length ? framing(faces, baseline) : null,
  };
}

/** metrics.json's face part: the analysis placed against the words and the pauses. */
export interface FaceMetrics extends Omit<FaceAnalysis, 'perSecond' | 'lookAways'> {
  /** Facing the camera over speaking time (first word to last), whole percent. */
  eyeContactPct: number;
  eyeContactBand: Band;
  /** Those that touch speaking time (reaching for Stop after the last word is not one). Looking away to think is normal: one that overlaps a pause says so. */
  lookAways: (Span & { duringPause: boolean })[];
  longestLookAwayMs: number;
}

export const eyeContactBand = (pct: number): Band => (pct >= FACE.contactGoodPct ? 'good' : pct >= FACE.contactOkPct ? 'ok' : 'flag');

/** The analysis seam's face step: eye contact over speaking time, and each look-away tagged when it overlaps a pause. */
export function faceMetrics(analysis: FaceAnalysis, words: { startMs: number; endMs: number }[], pauses: Span[] | null): FaceMetrics {
  const { perSecond, lookAways, ...rest } = analysis;
  // Seconds that touch the speaking time; with no words, the whole recording.
  const [from, to] = words.length ? [words[0].startMs, words.at(-1)!.endMs] : [0, Infinity];
  const counted = perSecond.filter((s, i) => s.frames && i * 1000 < to && (i + 1) * 1000 > from);
  const frames = counted.reduce((n, s) => n + s.frames, 0);
  const pct = frames ? Math.round(counted.reduce((n, s) => n + s.eyeContactPct * s.frames, 0) / frames) : 0;
  const tagged = lookAways
    .filter((l) => l.startMs < to && l.endMs > from)
    .map((l) => ({ ...l, duringPause: !!pauses?.some((p) => l.startMs < p.endMs && p.startMs < l.endMs) }));
  return {
    ...rest,
    eyeContactPct: pct,
    eyeContactBand: eyeContactBand(pct),
    lookAways: tagged,
    longestLookAwayMs: Math.max(0, ...tagged.map((l) => l.endMs - l.startMs)),
  };
}
