import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export type Logger = Record<'info' | 'warn' | 'error', (message: string, extra?: unknown) => void>;

const format = (extra: unknown) => (extra === undefined ? '' : ` ${extra instanceof Error ? (extra.stack ?? String(extra)) : JSON.stringify(extra)}`);

// shortcut: no rotation, main.log grows forever; add rotation if it ever gets big.
export function createLogger(file: string): Logger {
  mkdirSync(path.dirname(file), { recursive: true });
  const write = (level: keyof Logger) => (message: string, extra?: unknown) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${level} ${message}${format(extra)}\n`);
    } catch {
      // a full disk must not break the app; there is nowhere else to report it
    }
  };
  return { info: write('info'), warn: write('warn'), error: write('error') };
}
