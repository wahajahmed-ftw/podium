import { bridge } from '../bridge/bridge';

/** The browser's voice filters distort loudness (pauses) and pitch, so all three are off. Video (640×480) only with the camera on. */
export const openMedia = (camera: boolean): Promise<MediaStream> =>
  navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    video: camera && { width: 640, height: 480 },
  });

export interface Recording {
  /** performance.now() at the MediaRecorder 'start' event: time 0 for audio, words and face frames. */
  t0: number;
  /** ms since t0. */
  elapsedMs(): number;
  /** Stops, waits for the last chunk to reach main, runs `beforeFinish` (the camera's features), then finishes the session. Rejects if any chunk failed. */
  stop(beforeFinish?: () => Promise<void>): Promise<void>;
}

/** Records the stream (audio, plus video when it has a camera track) and sends each 1 s chunk to main, strictly in order. Resolves once recording has started. */
export function startRecording(stream: MediaStream, sessionId: string, onError: (err: unknown) => void): Promise<Recording> {
  // Either way the file is WebM (recording.webm); decode takes the audio out of it.
  const options = stream.getVideoTracks().length
    ? { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 1_000_000 }
    : { mimeType: 'audio/webm;codecs=opus' };
  const recorder = new MediaRecorder(stream, options);
  let t0 = 0;
  let seq = 0;
  let failed: unknown;
  let sent = Promise.resolve();
  const halt = () => {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((t) => t.stop());
  };
  const fail = (err: unknown) => {
    if (failed) return;
    failed = err ?? new Error('Recording failed');
    halt();
    onError(failed);
  };

  recorder.ondataavailable = ({ data }) => {
    if (!data.size || failed) return;
    const n = seq++;
    sent = sent.then(async () => {
      if (!failed) await bridge().invoke('session.appendChunk', { sessionId, seq: n, bytes: await data.arrayBuffer() });
    }).catch(fail);
  };
  recorder.onerror = (e) => fail((e as ErrorEvent).error);

  const recording: Recording = {
    get t0() {
      return t0;
    },
    elapsedMs: () => performance.now() - t0,
    async stop(beforeFinish) {
      const durationMs = Math.round(performance.now() - t0);
      const wasRecording = recorder.state !== 'inactive'; // stop() makes it inactive at once; 'stop' fires after the final chunk
      const stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve, { once: true }));
      halt();
      if (wasRecording) await stopped;
      await sent;
      if (failed) throw failed;
      await beforeFinish?.();
      await bridge().invoke('session.finishRecording', { sessionId, durationMs, t0Epoch: Math.round(performance.timeOrigin + t0) });
    },
  };
  return new Promise((resolve) => {
    recorder.onstart = () => {
      t0 = performance.now();
      resolve(recording);
    };
    recorder.start(1000);
  });
}
