import { describe, expect, it } from 'vitest';
import { squirrelArgs, updateExe } from './squirrel-startup';

const EXE = 'C:\\Users\\w\\AppData\\Local\\podium\\app-0.1.0\\Podium.exe';

describe('squirrelArgs', () => {
  it('makes the shortcuts on install and update, removes them on uninstall, and only quits when obsolete', () => {
    expect(squirrelArgs([EXE, '--squirrel-install', '0.1.0'], 'win32', EXE)).toEqual(['--createShortcut=Podium.exe']);
    expect(squirrelArgs([EXE, '--squirrel-updated', '0.2.0'], 'win32', EXE)).toEqual(['--createShortcut=Podium.exe']);
    expect(squirrelArgs([EXE, '--squirrel-uninstall', '0.2.0'], 'win32', EXE)).toEqual(['--removeShortcut=Podium.exe']);
    expect(squirrelArgs([EXE, '--squirrel-obsolete', '0.1.0'], 'win32', EXE)).toEqual([]);
  });
  it('starts normally on the first run after install, with no flag, and never on a Mac', () => {
    expect(squirrelArgs([EXE, '--squirrel-firstrun'], 'win32', EXE)).toBeNull();
    expect(squirrelArgs([EXE], 'win32', EXE)).toBeNull();
    expect(squirrelArgs(['/Applications/Podium.app/Contents/MacOS/Podium', '--squirrel-install'], 'darwin', EXE)).toBeNull();
  });
});

describe('updateExe', () => {
  it('is in the install folder, one level above the versioned app folder', () => {
    expect(updateExe(EXE)).toBe('C:\\Users\\w\\AppData\\Local\\podium\\Update.exe');
  });
});
