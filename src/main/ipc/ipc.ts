import { ipcMain } from 'electron';
import { commands, type AppStatus, type Command, type Request, type Responses, type Settings } from '@shared/bridge-contract/bridge-contract';
import { pickTopic, searchUrl, topicById, topicPool } from '@core/topics/topics';
import { isTrustedSender } from '@main/security/security';
import type { Logger } from '@main/logger/logger';
import type { Pipeline } from '@main/pipeline/pipeline';
import type { Coach } from '@main/pipeline/stages/coach';
import type { SessionStore } from '@main/session-store/session-store';

export interface HandlerDeps {
  getStatus(): Promise<AppStatus>;
  setup: { start(): Promise<void>; cancel(): void };
  claudeCode: { install(): Promise<void>; signIn(): Promise<void> };
  settings: { get(): Settings; set(settings: Settings): void };
  requestMedia(kind: Request<'media.requestAccess'>['kind']): Promise<boolean>;
  sessions: SessionStore;
  pipeline: Pick<Pipeline, 'start' | 'cancel' | 'rerun'>;
  coach: Pick<Coach, 'start' | 'running'>;
  /** shell.openExternal: only ever given a URL main built from a fixed template. */
  openExternal(url: string): Promise<void>;
}

/** The spin never lands on a topic from the last 40 sessions. */
export const RECENT_WINDOW = 40;

/** Takes the invoke's raw argument list, as the renderer sent it. */
type Handler = (args: unknown[]) => Promise<unknown>;

/** The renderer is untrusted: at most one argument, and it must match the command's schema exactly. */
function parseRequest<C extends Command>(command: C, args: unknown[]): Request<C> {
  const parsed = args.length <= 1 ? commands[command].safeParse(args[0]) : undefined;
  if (!parsed?.success) throw new Error(`Invalid request for ${command}`);
  return parsed.data as Request<C>;
}

/** Electron-free, so the bridge-seam tests call these exactly as ipcMain would. */
export function makeHandlers(deps: HandlerDeps): Record<Command, Handler> {
  const answer: { [C in Command]: (request: Request<C>) => Responses[C] | Promise<Responses[C]> } = {
    'app.getStatus': () => deps.getStatus(),
    'setup.run': () => deps.setup.start(),
    'setup.cancel': () => deps.setup.cancel(),
    'claude.install': () => deps.claudeCode.install(),
    'claude.signIn': () => deps.claudeCode.signIn(),
    'settings.get': () => deps.settings.get(),
    'settings.set': (settings) => {
      deps.settings.set(settings);
      return deps.settings.get();
    },
    'media.requestAccess': async ({ kind }) => ({ granted: await deps.requestMedia(kind) }),
    'topics.next': ({ mode, category, skip }) => pickTopic(topicPool(mode, category), deps.sessions.recentTopicIds(RECENT_WINDOW), skip),
    'session.create': (request) => deps.sessions.create(request),
    'session.saveNotes': (request) => deps.sessions.saveNotes(request),
    'session.abandon': ({ sessionId }) => deps.sessions.abandon(sessionId),
    'research.search': ({ engine, topicId }) => deps.openExternal(searchUrl(engine, topicById(topicId)!)),
    'session.appendChunk': (request) => deps.sessions.appendChunk(request),
    'session.finishRecording': (request) => deps.sessions.finish(request),
    'session.saveFace': (request) => deps.sessions.saveFace(request),
    'session.list': (request) => deps.sessions.list(request),
    'session.delete': ({ sessionId }) => {
      deps.pipeline.cancel(sessionId); // a job must not write into the folder being removed
      deps.sessions.remove(sessionId);
    },
    'session.get': ({ sessionId }) => ({ ...deps.sessions.get(sessionId), coaching: deps.coach.running(sessionId) }),
    // These answer once the job is under way (or refused); progress reaches the renderer as analysis.* events.
    'analysis.start': ({ sessionId }) => void deps.pipeline.start(sessionId),
    'analysis.cancel': ({ sessionId }) => deps.pipeline.cancel(sessionId),
    'analysis.rerun': ({ sessionId, fromStage }) => void deps.pipeline.rerun(sessionId, fromStage),
    'coach.run': ({ sessionId }) => void deps.coach.start(sessionId, { manual: true }), // the outcome comes as coach.done
    'progress.summary': () => deps.sessions.progress(),
  };
  const handler = <C extends Command>(command: C): Handler => async (args) => answer[command](parseRequest(command, args));
  return Object.fromEntries(Object.keys(commands).map((c) => [c, handler(c as Command)])) as Record<Command, Handler>;
}

/** `devServerUrl` is trusted only when unpackaged; main.ts passes undefined in production. */
export function registerIpc(handlers: Record<Command, Handler>, devServerUrl: string | undefined, log: Logger): void {
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event, devServerUrl)) {
        log.warn('refused IPC from an untrusted sender', { channel, url: event.senderFrame?.url });
        throw new Error('Untrusted sender');
      }
      try {
        return await handler(args);
      } catch (err) {
        log.error(`${channel} failed`, err);
        throw err;
      }
    });
  }
}
