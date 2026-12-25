/**
 * Every tunable number in the local metrics, in one place for the eval set to calibrate.
 * Bump THRESHOLDS_VERSION when any value here or any metric rule changes: the metrics stage's cache key carries it,
 * so re-analysis reruns metrics onward while decode, transcribe and signal stay cached.
 */
export const THRESHOLDS_VERSION = 2; // 1 = fillers only

/** Shorter speeches (by decoded length) are kept but marked "too short to analyse". */
export const TOO_SHORT_MS = 15_000;

/** Fillers/min: good < 2, ok 2–4 (both edges ok), flag > 4 (tunable). */
export const FILLER_BAND_EDGES = { good: 2, flag: 4 };

export const PACE = {
  /** WPM: good 120–165, ok 90–120 or 165–180, flag < 90 or > 180 (tunable). Edges belong to the better band. */
  good: [120, 165],
  ok: [90, 180],
  sparklineBucketMs: 15_000,
  /** A first word later than this is a slow start (tunable). */
  slowStartMs: 3000,
} as const;

export const PAUSES = {
  /** Gap edges (s): < 0.3 nothing, 0.3–1.0 natural, 1.0–2.0 beat/hesitation, ≥ 2.0 long. Lower edges inclusive. */
  minMs: 300,
  shortMs: 1000,
  longMs: 2000,
  /** A gap is a pause only if ≥ 80% of its RMS frames are below max(0.02, 3 × noise floor). */
  quietShare: 0.8,
  quietRmsMin: 0.02,
  noiseFloorFactor: 3,
  /** Noise floor = this percentile of RMS over the whole recording. */
  noiseFloorPercentile: 10,
  /** Hesitation pauses (mid-sentence, ≥ 1 s), fillers and repetitions this close (or closer) chain into a hesitation cluster. */
  clusterGapMs: 1500,
} as const;

/** Not yet validated: guesses until the eval set calibrates them. */
export const PITCH = {
  /** Frames further than this from the median are octave errors and dropped. */
  octaveErrorSt: 12,
  /** SD (st): < 2.0 flat, 2.0–4.0 varied (both edges), > 4.0 very varied. */
  flatBelowSt: 2,
  veryVariedAboveSt: 4,
  flatWindowMs: 5000,
  flatWindowSdBelowSt: 1.5,
  flatWindowMinVoiced: 0.6,
} as const;

/** Camera, tunable. Angles in degrees; blendshape scores and frame positions are 0–1. */
export const FACE = {
  /** Facing the camera, per frame: |yaw − base| < 12°, |pitch − base| < 10°, every gaze blendshape < 0.35 above its base. */
  contactYawDeg: 12,
  contactPitchDeg: 10,
  contactGazeAbove: 0.35,
  /** Calibration needs a face in at least this share of the countdown's frames, or they are asked to retry. */
  calibrationMinPresent: 0.7,
  lookAwayMinMs: 1000,
  faceLostMinMs: 1000,
  /** A smile: the mean of mouthSmileLeft/Right above 0.4 for at least 0.5 s. */
  smileAbove: 0.4,
  smileMinMs: 500,
  /** Head tilt: roll more than 10° from base, held for at least 3 s. */
  tiltDeg: 10,
  tiltMinMs: 3000,
  /** Eye contact % over speaking time: good ≥ 70, ok 50–70, flag < 50 (lower edges inclusive). */
  contactGoodPct: 70,
  contactOkPct: 50,
  /** Head movement, the mean of the yaw and pitch SDs: < 2° very still, 2–8° natural, > 8° lots of movement. */
  stillBelowDeg: 2,
  busyAboveDeg: 8,
  /** Expressiveness = SD of smile + SD of brow; < 0.05 low, > 0.25 high. Guesses until calibrated. */
  expressiveLowBelow: 0.05,
  expressiveHighAbove: 0.25,
  /** Framing against calibration: the face centre moved over 0.1 of the frame, or its size ×1.25 / ×0.8. */
  framingShift: 0.1,
  tooCloseRatio: 1.25,
  tooFarRatio: 0.8,
} as const;
