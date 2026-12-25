import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { CategoryChoice, MODES, RESEARCH } from '@core/topics/topics';
import { Settings } from '@shared/bridge-contract/bridge-contract';
import type { Logger } from '@main/logger/logger';

/** Everything main persists: the renderer's Settings plus the resolved tool paths, which only main sets. */
const Stored = z.object({
  cameraOn: z.boolean().default(false), // first run: camera off
  category: CategoryChoice.default('mix'),
  speechSecs: Settings.shape.speechSecs.default({ 'off-the-cuff': MODES['off-the-cuff'].speechPolicy.defaultSecs, 'deep-research': MODES['deep-research'].speechPolicy.defaultSecs }),
  researchSecs: Settings.shape.researchSecs.default(RESEARCH.defaultSecs),
  toolPaths: z.object({ claude: z.string().optional(), uv: z.string().optional() }).default({}),
});
export type StoredSettings = z.infer<typeof Stored>;

// Settings stay in this JSON file, not in SQLite.
export function openSettings(file: string, log: Pick<Logger, 'warn'>) {
  let stored = load(file, log);
  return {
    get: (): StoredSettings => stored,
    /** Validates before writing; an invalid patch throws and leaves the saved settings as they were. */
    update(patch: Partial<StoredSettings>): StoredSettings {
      const next = Stored.parse({ ...stored, ...patch });
      writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2));
      renameSync(`${file}.tmp`, file); // atomic, so a crash mid-write never leaves half a file
      return (stored = next);
    },
  };
}

function load(file: string, log: Pick<Logger, 'warn'>): StoredSettings {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('settings.json unreadable, using defaults', err);
    return Stored.parse({});
  }
  try {
    return Stored.parse(JSON.parse(text));
  } catch (err) {
    log.warn('settings.json is corrupt, using defaults', err);
    return Stored.parse({});
  }
}
