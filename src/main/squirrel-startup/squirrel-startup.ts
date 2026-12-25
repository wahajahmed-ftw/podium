import path from 'node:path';

/**
 * Squirrel.Windows starts the app with a --squirrel-* flag while installing, updating or uninstalling it, and expects it
 * to do its part and quit fast. The Update.exe arguments for that ([] = just quit), or null for a normal start.
 */
export function squirrelArgs(argv: string[], platform: NodeJS.Platform = process.platform, execPath = process.execPath): string[] | null {
  if (platform !== 'win32') return null;
  const exe = path.win32.basename(execPath);
  switch (argv[1]) {
    case '--squirrel-install':
    case '--squirrel-updated':
      return [`--createShortcut=${exe}`]; // Start menu and desktop, Update.exe's default locations
    case '--squirrel-uninstall':
      return [`--removeShortcut=${exe}`]; // their recordings and data in %APPDATA% are kept
    case '--squirrel-obsolete':
      return [];
    default:
      return null;
  }
}

/** Squirrel puts the app in <install dir>\app-<version>\ and its Update.exe one level up. */
export const updateExe = (execPath = process.execPath): string => path.win32.resolve(path.win32.dirname(execPath), '..', 'Update.exe');
