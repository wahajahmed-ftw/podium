import type { Delegate, FaceFeatures, FaceFrame } from '@core/face-metrics/face-metrics';

/** Page → worker: one frame, stamped on the page clock. clockMs is the raw performance.now(), only for MediaPipe's own frame order. */
export interface ToWorker {
  bitmap: ImageBitmap;
  stampMs: number;
  clockMs: number;
  gen: number;
}
/** Worker → page. `dropped`: that frame failed in MediaPipe and is not counted either way. */
export type FromWorker =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'failed'; message: string }
  | { type: 'frame'; gen: number; stampMs: number; face: FaceFeatures | null }
  | { type: 'dropped' };

const FPS = 15;

export interface FaceTracker {
  /** Which MediaPipe delegate is running: GPU, or CPU when GPU would not start. */
  delegate: Delegate;
  /** Starts a new run of frames stamped against `originMs` (a performance.now() value): the countdown's start, then t0. */
  restart(originMs: number): void;
  /** The frames since the last restart, in order. */
  frames(): FaceFrame[];
  stop(): void;
}

/**
 * MediaPipe Face Landmarker in a worker, fed ~15 fps of the unmirrored video. The page stamps each frame
 * (stampMs = performance.now() − origin) before posting it, so face times share the recording's clock.
 * One frame in flight at a time: a slow frame lowers the rate instead of queueing.
 */
export async function startFaceTracking(video: HTMLVideoElement): Promise<FaceTracker> {
  const worker = new Worker(new URL('./face-worker.ts', import.meta.url), { type: 'module' });
  const delegate = await new Promise<Delegate>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'ready') resolve(data.delegate);
      if (data.type === 'failed') reject(new Error(data.message));
    };
    worker.onerror = (e) => reject(new Error(e.message || 'The face tracker did not start'));
  }).catch((err: unknown) => {
    worker.terminate();
    throw err;
  });

  let origin = performance.now();
  let gen = 0;
  let busy = false;
  let frames: FaceFrame[] = [];
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    busy = false;
    if (data.type === 'frame' && data.gen === gen) frames.push({ t: data.stampMs, face: data.face });
  };
  const timer = setInterval(() => {
    if (busy || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    busy = true;
    const clockMs = performance.now();
    const message = { stampMs: Math.round(clockMs - origin), clockMs, gen };
    createImageBitmap(video).then(
      (bitmap) => worker.postMessage({ ...message, bitmap } satisfies ToWorker, [bitmap]),
      () => (busy = false),
    );
  }, 1000 / FPS);

  return {
    delegate,
    restart(originMs) {
      origin = originMs;
      gen++; // frames already in flight belong to the old run and are dropped
      frames = [];
    },
    frames: () => frames,
    stop() {
      clearInterval(timer);
      worker.terminate();
    },
  };
}
