import { systemPreferences } from 'electron';
import type { AppStatus } from '@shared/bridge-contract/bridge-contract';

// Off macOS there is no app-level prompt (askForMediaAccess is macOS-only), so both read as granted and Chromium's own
// permission flow decides; Windows' privacy switch, if off, makes getUserMedia fail when recording starts.
const ELSEWHERE: AppStatus['media'] = { camera: 'granted', mic: 'granted' };

/** Read-only: asking (askForMediaAccess) happens only when recording first needs it, and the camera only when switched on. */
export const mediaStatus = (platform: NodeJS.Platform = process.platform): AppStatus['media'] =>
  platform === 'darwin' ? { camera: systemPreferences.getMediaAccessStatus('camera'), mic: systemPreferences.getMediaAccessStatus('microphone') } : ELSEWHERE;

/** Asks macOS once (it answers from its stored choice after that): the mic when a recording first needs it, the camera only when switched on. */
export const requestMedia = (kind: 'camera' | 'microphone', platform: NodeJS.Platform = process.platform): Promise<boolean> =>
  platform === 'darwin' ? systemPreferences.askForMediaAccess(kind) : Promise.resolve(true);
