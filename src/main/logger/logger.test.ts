import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger';

describe('createLogger', () => {
  it('creates the logs folder and appends one timestamped line per call', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'coach-log-')), 'logs', 'main.log');
    const log = createLogger(file);
    log.info('started', { version: '0.1.0' });
    log.error('boom', new Error('bad thing'));
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z info started {"version":"0.1.0"}$/);
    expect(lines[1]).toMatch(/ error boom Error: bad thing/);
  });
});
