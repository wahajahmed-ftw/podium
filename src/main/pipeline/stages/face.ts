import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FaceFile } from '@shared/bridge-contract/bridge-contract';
import { analyseFace } from '@core/face-metrics/face-metrics';
import { THRESHOLDS_VERSION } from '@core/thresholds/thresholds';
import { FACE_FRAMES } from '@main/session-store/session-store';
import type { Stage } from '../pipeline';

/**
 * The renderer's camera features → per-second aggregates and events (face.json). Skipped when the camera
 * was off. Optional: a bad file leaves the face metrics null with a reason, never the voice report.
 */
export const face: Stage<'face'> = {
  name: 'face',
  inputs: [FACE_FRAMES],
  output: 'face.json',
  optional: true,
  version: async () => `face-v1|thresholds-v${THRESHOLDS_VERSION}`,
  skip: (_, dir) => (existsSync(path.join(dir, FACE_FRAMES)) ? undefined : 'The camera was off'),
  run: async ({ dir }) => analyseFace(FaceFile.parse(JSON.parse(readFileSync(path.join(dir, FACE_FRAMES), 'utf8')))),
};
