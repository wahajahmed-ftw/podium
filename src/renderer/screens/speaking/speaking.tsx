import { useEffect, useRef, useState } from 'react';
import { CAMERA_SETTINGS_URL, MIC_SETTINGS_URL } from '@shared/bridge-contract/bridge-contract';
import { calibrate } from '@core/face-metrics/face-metrics';
import { FRAMEWORK_CUES, type Topic } from '@core/topics/topics';
import { bridge } from '../../bridge/bridge';
import { formatClock, ringState, TimerRing } from '../../components/timer-ring/timer-ring';
import { startFaceTracking, type FaceTracker } from '../../face-tracking/face-tracking';
import { openMedia, startRecording } from '../../recorder/recorder';

type Phase =
  | { kind: 'asking' }
  | { kind: 'denied' }
  | { kind: 'camera-denied' }
  | { kind: 'countdown'; n: number }
  | { kind: 'calibration-failed' }
  | { kind: 'starting' } // countdown over, session and recorder being made: the camera toggle is off
  | { kind: 'recording'; elapsedMs: number }
  | { kind: 'saving' }
  | { kind: 'error'; message: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The structure cue for this moment: one per third of the speech. */
const cueIndex = (elapsedMs: number, speechMs: number): number => Math.min(2, Math.floor((3 * elapsedMs) / speechMs));

/**
 * Permissions (asked through main: the camera only when it is on) → 3·2·1, which calibrates the camera → record with the
 * timing ring → save → onDone(sessionId). The camera toggle is a remembered setting; switching it restarts the countdown.
 * Deep research passes the session it made for the notes; Off the cuff makes its session once the countdown ends.
 */
export function Speaking({
  topic,
  speechSecs,
  cameraOn,
  onCamera,
  sessionId: researched,
  retryOf,
  onDone,
  onBack,
}: {
  topic: Topic;
  speechSecs: number;
  cameraOn: boolean;
  onCamera: (on: boolean) => void;
  sessionId?: string;
  /** Off the cuff Retry this topic: the session this one retries. */
  retryOf?: string;
  onDone: (sessionId: string) => void;
  onBack: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'asking' });
  const [attempt, setAttempt] = useState(0); // "Try again" after a failed calibration
  const [uncalibrated, setUncalibrated] = useState(false); // they chose to go on without a baseline
  const stopRef = useRef<() => void>(undefined);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | undefined;
    let tracker: FaceTracker | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    setPhase({ kind: 'asking' });
    const fail = (err: unknown) => {
      clearInterval(tick);
      tracker?.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (!cancelled) setPhase({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    };
    (async () => {
      const { granted } = await bridge().invoke('media.requestAccess', { kind: 'microphone' });
      if (cancelled) return;
      if (!granted) return setPhase({ kind: 'denied' });
      if (cameraOn && !(await bridge().invoke('media.requestAccess', { kind: 'camera' })).granted) return cancelled || setPhase({ kind: 'camera-denied' });
      stream = await openMedia(cameraOn);
      if (cancelled) return stream.getTracks().forEach((t) => t.stop());
      if (cameraOn) {
        video.current!.srcObject = stream;
        tracker = await startFaceTracking(video.current!);
        if (cancelled) return tracker.stop();
      }
      tracker?.restart(performance.now());
      for (const n of [3, 2, 1]) {
        if (cancelled) return;
        setPhase({ kind: 'countdown', n });
        await sleep(1000);
      }
      if (cancelled) return;
      setPhase({ kind: 'starting' });
      // The countdown's frames are the baseline; under 70% with a face, they are asked to retry.
      const baseline = tracker && !uncalibrated ? calibrate(tracker.frames().map((f) => f.face)).baseline : null;
      if (tracker && !uncalibrated && !baseline) return setPhase({ kind: 'calibration-failed' });
      const sessionId = researched ?? (await bridge().invoke('session.create', { mode: 'off-the-cuff', topicId: topic.id, speechSecs, ...(retryOf && { retryOf }) })).sessionId;
      if (cancelled) return;
      const recording = await startRecording(stream, sessionId, fail);
      if (cancelled) return void recording.stop().catch(() => {});
      tracker?.restart(recording.t0); // from here every frame is stamped on the recording's clock
      let stopping = false;
      stopRef.current = () => {
        if (stopping) return;
        stopping = true;
        clearInterval(tick);
        setPhase({ kind: 'saving' });
        const face = tracker && { delegate: tracker.delegate, baseline, frames: tracker.frames() };
        tracker?.stop();
        recording.stop(face ? () => bridge().invoke('session.saveFace', { sessionId, face }) : undefined).then(() => onDone(sessionId), fail);
      };
      tick = setInterval(() => {
        const elapsedMs = recording.elapsedMs();
        if (ringState(elapsedMs, speechSecs * 1000).stop) stopRef.current?.();
        else setPhase({ kind: 'recording', elapsedMs });
      }, 100);
    })().catch(fail);
    return () => {
      cancelled = true;
      clearInterval(tick);
      tracker?.stop();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [speechSecs, onDone, researched, retryOf, topic.id, cameraOn, attempt, uncalibrated]);

  // A researched session that never recorded is closed (deleted, or kept for its notes); if audio already arrived, main refuses and it stays.
  const leave = () =>
    void (researched ? bridge().invoke('session.abandon', { sessionId: researched }) : Promise.resolve()).catch(() => {}).finally(onBack);

  const live = phase.kind === 'starting' || phase.kind === 'recording' || phase.kind === 'saving';
  const calibrating = cameraOn && !uncalibrated;
  return (
    <main className={cameraOn ? 'stage speaking with-camera' : 'stage speaking'}>
      <header className="speaking-bar">
        <p className={phase.kind === 'recording' ? 'recording' : 'recording off'}>REC {formatClock(phase.kind === 'recording' ? Math.floor(phase.elapsedMs / 1000) : 0)}</p>
        <button type="button" role="switch" aria-checked={cameraOn} className="camera-toggle" disabled={live} onClick={() => onCamera(!cameraOn)}>
          Camera
          <span className="switch" aria-hidden="true" />
        </button>
      </header>
      {cameraOn && phase.kind !== 'camera-denied' && (
        // Mirrored on screen only; the tracker reads the unmirrored frames.
        <video ref={video} className="preview" autoPlay muted playsInline aria-label="Your camera preview (mirrored)" />
      )}
      <p className="topic">{topic.text}</p>
      {phase.kind === 'asking' && <p role="status">{cameraOn ? 'Starting the microphone and camera…' : 'Checking the microphone…'}</p>}
      {phase.kind === 'countdown' && (
        <>
          {calibrating && <p className="calibrating">Look at the lens, relaxed face (calibrating)</p>}
          <p className="countdown" role="status" aria-live="assertive">
            {phase.n}
          </p>
        </>
      )}
      {phase.kind === 'calibration-failed' && (
        <div role="alert" className="stack">
          <p>Can’t see you clearly. Face the screen with some light on your face, then try again.</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
            <button type="button" className="btn" onClick={() => setUncalibrated(true)}>
              Go on without calibrating
            </button>
          </div>
        </div>
      )}
      {phase.kind === 'recording' && (
        <>
          <TimerRing elapsedMs={phase.elapsedMs} speechMs={speechSecs * 1000} />
          <ol className="cues" aria-label="Structure cues">
            {FRAMEWORK_CUES[topic.framework].map((cue, i) => (
              <li key={cue} aria-current={i === cueIndex(phase.elapsedMs, speechSecs * 1000) ? 'step' : undefined}>
                {cue}
              </li>
            ))}
          </ol>
          <button type="button" className="btn btn-stop" onClick={() => stopRef.current?.()}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
            Stop early
          </button>
        </>
      )}
      {phase.kind === 'saving' && <p role="status">Saving…</p>}
      {phase.kind === 'denied' && (
        <div role="alert">
          <p>Podium can’t use the microphone. Allow it in System Settings › Privacy &amp; Security › Microphone, then reopen the app.</p>
          <a href={MIC_SETTINGS_URL} target="_blank" rel="noreferrer">
            Open System Settings
          </a>
        </div>
      )}
      {phase.kind === 'camera-denied' && (
        <div role="alert">
          <p>
            Podium can’t use the camera. Allow it in System Settings › Privacy &amp; Security › Camera and reopen the app, or switch the camera off
            to speak with the microphone only.
          </p>
          <a href={CAMERA_SETTINGS_URL} target="_blank" rel="noreferrer">
            Open System Settings
          </a>
        </div>
      )}
      {phase.kind === 'error' && <p role="alert">Recording failed: {phase.message}</p>}
      {(phase.kind === 'denied' || phase.kind === 'camera-denied' || phase.kind === 'error') && (
        <button type="button" className="btn" onClick={leave}>
          ‹ Home
        </button>
      )}
    </main>
  );
}
