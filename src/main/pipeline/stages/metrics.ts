import type { Metrics, Word } from '@shared/bridge-contract/bridge-contract';
import { faceMetrics, type FaceAnalysis } from '@core/face-metrics/face-metrics';
import { fillerMetrics } from '@core/fillers/fillers';
import { paceMetrics } from '@core/pace/pace';
import { pauseMetrics } from '@core/pauses/pauses';
import { pitchMetrics } from '@core/pitch/pitch';
import { THRESHOLDS_VERSION } from '@core/thresholds/thresholds';
import type { Stage } from '../pipeline';
import type { Signal } from './signal';

/**
 * The analysis seam (golden-tested): transcript, decoded length, signal and (camera on) face data in, metrics out.
 * No signal → pauses and pitch null, with why. No face data → face null; with a reason only when the face stage failed.
 */
export function computeMetrics(
  words: Word[],
  durationMs: number,
  signal: Signal | null,
  { signalError = 'no signal', face = null, faceError }: { signalError?: string; face?: FaceAnalysis | null; faceError?: string } = {},
): Metrics {
  const pitch = signal && pitchMetrics(signal);
  const pauses = signal && pauseMetrics(words, signal);
  const missing = `Pause and pitch analysis failed: ${signalError}`;
  return {
    thresholdsVersion: THRESHOLDS_VERSION,
    durationMs,
    fillers: fillerMetrics(words, durationMs),
    pace: paceMetrics(words, durationMs),
    pauses,
    pitch,
    face: face && faceMetrics(face, words, pauses?.pauses ?? null),
    unavailable: {
      ...(signal ? (pitch ? {} : { pitch: 'No voiced speech was found.' }) : { pauses: missing, pitch: missing }),
      ...(faceError && { face: `Camera analysis failed: ${faceError}` }),
    },
  };
}

export const metrics: Stage<'metrics'> = {
  name: 'metrics',
  inputs: ['audio.json', 'transcript.json', 'signal.json', 'face.json'],
  output: 'metrics.json',
  // Thresholds and rules are versioned in core: a bump reruns only metrics onward. Whether signal succeeded is part of the key
  // too, so a stale signal.json left by a failed re-measure never stands in for a good one.
  version: async ({ results }) => `metrics-v${THRESHOLDS_VERSION}|${results.signal ? 'signal' : 'no-signal'}|${results.face ? 'face' : 'no-face'}`,
  skip: ({ transcribe }) => (transcribe ? undefined : 'No transcript'),
  run: async ({ results, errors }) =>
    computeMetrics(results.transcribe!.words, results.decode!.durationMs, results.signal ?? null, {
      signalError: errors.signal,
      face: results.face,
      faceError: errors.face,
    }),
};
