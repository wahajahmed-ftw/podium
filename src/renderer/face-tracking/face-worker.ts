import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { frameFeatures, type Delegate } from '@core/face-metrics/face-metrics';
import type { FromWorker, ToWorker } from './face-tracking';

// Bundled with the app (public/mediapipe/, see scripts/fetch-mediapipe.mjs): nothing comes from a CDN.
const BASE = new URL('/mediapipe/', self.location.href).href;
const send = (message: FromWorker) => self.postMessage(message);

const create = async (delegate: Delegate) =>
  FaceLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(`${BASE}wasm`, true), {
    baseOptions: { modelAssetPath: `${BASE}face_landmarker.task`, delegate },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });

let landmarker: FaceLandmarker | undefined;
let lastClockMs = -1;

(async () => {
  let delegate: Delegate = 'GPU';
  try {
    landmarker = await create('GPU');
  } catch {
    delegate = 'CPU'; // no WebGL2 in this worker: slower, same results
    landmarker = await create('CPU');
  }
  send({ type: 'ready', delegate });
})().catch((err: unknown) => send({ type: 'failed', message: err instanceof Error ? err.message : String(err) }));

// Only features leave the worker: the landmarks and the image stay here and are dropped with the frame.
self.onmessage = ({ data: { bitmap, stampMs, clockMs, gen } }: MessageEvent<ToWorker>) => {
  try {
    if (!landmarker || clockMs <= lastClockMs) return send({ type: 'dropped' });
    lastClockMs = clockMs; // MediaPipe's VIDEO mode needs rising timestamps; the page's clock gives them (this worker never reads its own)
    send({ type: 'frame', gen, stampMs, face: frameFeatures(landmarker.detectForVideo(bitmap, clockMs)) });
  } catch {
    send({ type: 'dropped' });
  } finally {
    bitmap.close();
  }
};
