import { z } from 'zod';
import type { CoachFeedback } from '@core/coaching/coaching';
import { FaceFeatures, type FaceMetrics } from '@core/face-metrics/face-metrics';
import type { FillerMetrics } from '@core/fillers/fillers';
import type { FocusKey, LocalReport } from '@core/local-report/local-report';
import type { PaceMetrics } from '@core/pace/pace';
import type { PauseMetrics } from '@core/pauses/pauses';
import type { PitchMetrics } from '@core/pitch/pitch';
import type { ProgressSummary } from '@core/progress/progress';
import { CategoryChoice, MODE_IDS, MODES, RESEARCH, topicById, type Topic } from '@core/topics/topics';

/** Whole minutes within a mode's range. */
const minutes = ({ minSecs, maxSecs }: { minSecs: number; maxSecs: number }) => z.int().min(minSecs).max(maxSecs).multipleOf(60);
const SpeechSecs = minutes(MODES['off-the-cuff'].speechPolicy);
const ResearchSecs = minutes(RESEARCH);

/** What the renderer may read and change: the camera toggle, the topic category and the last-used lengths per mode. Main keeps more (resolved tool paths) that the renderer never sets. */
export const Settings = z.strictObject({
  cameraOn: z.boolean(),
  category: CategoryChoice,
  speechSecs: z.strictObject({ 'off-the-cuff': SpeechSecs, 'deep-research': SpeechSecs }),
  researchSecs: ResearchSecs,
});
export type Settings = z.infer<typeof Settings>;

/** One Setup check item: ready or not, a plain reason when not, and the resolved binary when there is one. */
export interface Check {
  ok: boolean;
  reason?: string;
  path?: string;
}

/** macOS privacy status, as systemPreferences.getMediaAccessStatus returns it. */
export type MediaAccess = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

export interface AppStatus {
  claude: Check;
  /** ok when uv is found, the transcriber's Python environment is installed and its model downloaded. */
  sidecar: Check & { uv: Check; env: Check; model: Check };
  /** MediaPipe's face model and WASM, bundled with the renderer (camera only). */
  faceFiles: Check;
  media: { camera: MediaAccess; mic: MediaAccess };
}

/** The one-time setup job's two parts, in order: install the transcriber's Python packages, then download its model. */
export type SetupPart = 'packages' | 'model';
/** fraction: the whole job's share done, 0–1; never goes back, and 1 only once it has finished. line: the latest output line. */
export interface SetupProgress {
  part: SetupPart;
  fraction: number;
  line: string;
}

/** Ids main makes with randomUUID; the renderer sends these, never paths, and main builds every path from one. */
export const SessionId = z.uuidv4();
export const Mode = z.enum(MODE_IDS);
export type Mode = z.infer<typeof Mode>;
/** abandoned: Deep research left before any audio, kept for its notes. */
export type SessionStatus = 'recording' | 'recorded' | 'analysing' | 'local_ready' | 'failed' | 'too_short' | 'abandoned';

/** One History row (the `sessions` table, camelCase). durationMs is null when the app died mid-recording. */
export interface SessionRow {
  id: string;
  createdAt: number;
  mode: Mode;
  topicId: string;
  speechSecs: number;
  durationMs: number | null;
  status: SessionStatus;
  /** 1, or one more than the attempt it retried (`retryOf`, null when it was not a retry). */
  attempt: number;
  retryOf: string | null;
  /** The local report's next focus; null until there is one, and for sessions from before it was stored. */
  nextFocus: FocusKey | null;
  /** Overall out of 10 (scores_json); null until Claude's ratings are in, and for speeches with nothing measured. */
  overall: number | null;
}

/** One transcript word: id is its stable index, times are ms from the recorder start. */
export const Word = z.strictObject({ id: z.int().min(0), text: z.string(), startMs: z.int().min(0), endMs: z.int().min(0) });
export type Word = z.infer<typeof Word>;
/** What the sidecar's transcribe op answers; main validates it before anything is saved. */
export const Transcript = z.strictObject({ words: z.array(Word) });

/** metrics.json. durationMs is the decoded audio's length, the one every per-minute rate divides by. */
export interface Metrics {
  /** THRESHOLDS_VERSION when computed; a report made with another one is out of date. */
  thresholdsVersion: number;
  durationMs: number;
  fillers: FillerMetrics;
  pace: PaceMetrics;
  /** Null when the signal stage failed (or found no voice, for pitch); `unavailable` says why. */
  pauses: PauseMetrics | null;
  pitch: PitchMetrics | null;
  /** Null when the camera was off, or when its data failed (then `unavailable.face` says why). Absent in reports from before the camera. */
  face: FaceMetrics | null;
  unavailable: { pauses?: string; pitch?: string; face?: string };
}

/** The analysis pipeline's stages, in display order; coach runs apart, after localReport. */
export const STAGES = ['decode', 'transcribe', 'signal', 'face', 'metrics', 'localReport'] as const;
export type StageName = (typeof STAGES)[number];
export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'cached';

/** How the last coaching run for a session ended: feedback.json. A failed run keeps the last successful run's feedback. */
export type CoachOutcome = 'ok' | 'limit' | 'error' | 'auth';
export type CoachResult = { outcome: 'ok'; feedback: CoachFeedback } | { outcome: Exclude<CoachOutcome, 'ok'>; message: string; feedback?: CoachFeedback };

/** session.get: the row plus whatever analysis has produced so far (null until it exists). */
export interface SessionBundle {
  session: SessionRow;
  transcript: Word[] | null;
  metrics: Metrics | null;
  localReport: LocalReport | null;
  /** The last coaching run's outcome; claudeInput is exactly the text it sent (claude-input.json). */
  coach: CoachResult | null;
  claudeInput: string | null;
  /** Coaching is queued or running now. */
  coaching: boolean;
  /** How long coaching usually takes: the median of the last 5 successful runs (20 s before any). */
  coachTypicalMs: number;
}

/** Where a denied mic or camera is turned back on; the only external links the window opens. */
export const MIC_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
export const CAMERA_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera';

export const MAX_CHUNK_BYTES = 2 * 1024 * 1024;
export const MAX_NOTES_CHARS = 20_000;
const MAX_SPEECH_MS = (10 * 60 + 5 + 5) * 1000; // 10 min speech, 5 s wrap-up, slack for the final chunk

/** session.saveFace (face-frames.json): features per frame only, never landmarks or images; at most 30 fps over the longest speech. */
export const FaceFile = z.strictObject({
  delegate: z.enum(['GPU', 'CPU']),
  baseline: FaceFeatures.nullable(),
  frames: z.array(z.strictObject({ t: z.number().min(0).max(MAX_SPEECH_MS), face: FaceFeatures.nullable() })).max((30 * MAX_SPEECH_MS) / 1000),
});

/** Every command: the request schema main validates with, and (in Responses) what it answers. */
export const commands = {
  'app.getStatus': z.undefined(),
  /** Starts the setup job, or joins the one under way (it also starts by itself while anything is missing). */
  'setup.run': z.undefined(),
  'setup.cancel': z.undefined(),
  /** Runs Anthropic's Claude Code installer; then claude.signIn, then app.getStatus re-checks the plan. */
  'claude.install': z.undefined(),
  'claude.signIn': z.undefined(),
  'settings.get': z.undefined(),
  'settings.set': Settings,
  'media.requestAccess': z.strictObject({ kind: z.enum(['camera', 'microphone']) }),
  'topics.next': z.strictObject({ mode: Mode, category: CategoryChoice, skip: z.string().max(100).optional() }),
  /** retryOf: the session this one retries (Retry this topic); main checks it has the same topic and mode. */
  'session.create': z
    .discriminatedUnion('mode', [
      z.strictObject({ mode: z.literal('off-the-cuff'), topicId: z.string().max(100), speechSecs: SpeechSecs, retryOf: SessionId.optional() }),
      z.strictObject({
        mode: z.literal('deep-research'),
        topicId: z.string().max(100),
        speechSecs: SpeechSecs,
        researchSecs: ResearchSecs,
        retryOf: SessionId.optional(),
      }),
    ])
    .refine(({ mode, topicId }) => topicById(topicId)?.modes.includes(mode), 'not a topic of this mode'),
  'session.saveNotes': z.strictObject({ sessionId: SessionId, text: z.string().max(MAX_NOTES_CHARS) }),
  /** Leaving before speaking: deletes the session, or keeps it as `abandoned` when it has notes. */
  'session.abandon': z.strictObject({ sessionId: SessionId }),
  /** Opens the system browser on a fixed search URL that main builds from the topic; the renderer never sends a URL. */
  'research.search': z.strictObject({ engine: z.enum(['wikipedia', 'scholar']), topicId: z.string().max(100).refine((id) => topicById(id), 'unknown topic') }),
  'session.appendChunk': z.strictObject({
    sessionId: SessionId,
    seq: z.int().min(0),
    bytes: z.instanceof(ArrayBuffer).refine((b) => b.byteLength <= MAX_CHUNK_BYTES, 'chunk over 2 MB'),
  }),
  /** t0Epoch: wall-clock ms of the recorder's start (t0), kept in the session folder. */
  'session.finishRecording': z.strictObject({ sessionId: SessionId, durationMs: z.int().min(0).max(MAX_SPEECH_MS), t0Epoch: z.int().min(0) }),
  /** Camera on only, before finishRecording: the frames' features, stamped on the recording's clock. */
  'session.saveFace': z.strictObject({ sessionId: SessionId, face: FaceFile }),
  'session.list': z.strictObject({ limit: z.int().min(1).max(200), before: z.int().min(0).optional() }),
  'session.delete': z.strictObject({ sessionId: SessionId }),
  'session.get': z.strictObject({ sessionId: SessionId }),
  'analysis.start': z.strictObject({ sessionId: SessionId }),
  'analysis.cancel': z.strictObject({ sessionId: SessionId }),
  'analysis.rerun': z.strictObject({ sessionId: SessionId, fromStage: z.enum(STAGES) }),
  'coach.run': z.strictObject({ sessionId: SessionId }),
  'progress.summary': z.undefined(),
};

export interface Responses {
  'app.getStatus': AppStatus;
  /** Answers when the job has finished; its progress arrives as setup.progress meanwhile. Rejects with the failure, or 'Cancelled'. */
  'setup.run': void;
  'setup.cancel': void;
  /** Answers when the installer has finished; its output lines arrive as claude.installProgress meanwhile. Rejects with the failure. */
  'claude.install': void;
  /** Answers once a terminal window running `claude` is open; signing in happens there. Rejects when claude isn't found. */
  'claude.signIn': void;
  'settings.get': Settings;
  'settings.set': Settings;
  'media.requestAccess': { granted: boolean };
  'topics.next': Topic;
  'session.create': { sessionId: string; attempt: number };
  'session.saveNotes': void;
  'session.abandon': void;
  'research.search': void;
  'session.appendChunk': void;
  'session.finishRecording': void;
  'session.saveFace': void;
  'session.list': SessionRow[];
  'session.delete': void;
  'session.get': SessionBundle;
  'analysis.start': void;
  'analysis.cancel': void;
  'analysis.rerun': void;
  /** Manual re-run only; the first run follows the local report by itself, and nothing ever retries on its own. */
  'coach.run': void;
  /** History and Home: streak, 14-session trends and Work on next. */
  'progress.summary': ProgressSummary;
}

/** Main → renderer events. */
export interface Events {
  'analysis.stage': { sessionId: string; stage: StageName; status: StageStatus; error?: string };
  'analysis.localReady': { sessionId: string };
  'coach.done': { sessionId: string; outcome: CoachOutcome; message?: string };
  'setup.progress': SetupProgress;
  'claude.installProgress': { line: string };
}
export type EventName = keyof Events;

export type Command = keyof typeof commands;
export type Request<C extends Command> = z.infer<(typeof commands)[C]>;

/** window.bridge: the renderer's only way to reach main. */
export interface Bridge {
  invoke<C extends Command>(command: C, ...request: Request<C> extends undefined ? [] : [Request<C>]): Promise<Responses[C]>;
  /** Listens to one main → renderer event; returns the unsubscribe. */
  on<E extends EventName>(event: E, listener: (payload: Events[E]) => void): () => void;
}
