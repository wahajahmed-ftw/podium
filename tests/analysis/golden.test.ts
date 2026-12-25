import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { face } from '@main/pipeline/stages/face';
import { computeMetrics } from '@main/pipeline/stages/metrics';
import { localReport } from '@main/pipeline/stages/local-report';

// Analysis seam: session-folder files (transcript, decoded length, signal, and the camera's face-frames.json
// when it was on) in → metrics and local report out. UPDATE_GOLDEN=1 rewrites the expected files; review the diff.
// clean-good has camera frames (scripts/make-face-fixture.mjs); dashboards-flag is voice only, so eye contact and framing never
// appear there. too-short has only audio.json, as a session under 15 s does.
const FIXTURES = path.join(__dirname, '..', 'fixtures');
const has = (c: string, f: string) => existsSync(path.join(FIXTURES, c, f));
const read = (c: string, f: string) => JSON.parse(readFileSync(path.join(FIXTURES, c, f), 'utf8'));
const golden = (c: string, f: string, actual: unknown) => {
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path.join(FIXTURES, c, f), `${JSON.stringify(actual, null, 2)}\n`);
  expect(actual).toEqual(read(c, f));
};
const cases = readdirSync(FIXTURES).filter((c) => has(c, 'audio.json'));
const metricsOf = async (c: string) =>
  computeMetrics(read(c, 'transcript.json').words, read(c, 'audio.json').durationMs, read(c, 'signal.json'), {
    face: has(c, 'face-frames.json') ? await face.run({ dir: path.join(FIXTURES, c) } as Parameters<typeof face.run>[0]) : null,
  });

describe('analysis seam: golden metrics', () => {
  it.each(cases.filter((c) => has(c, 'transcript.json')))('%s', async (c) => golden(c, 'expected-metrics.json', await metricsOf(c)));
});

describe('analysis seam: golden local report', () => {
  it.each(cases)('%s', async (c) => {
    const transcribed = has(c, 'transcript.json');
    const results = { decode: read(c, 'audio.json'), ...(transcribed && { transcribe: read(c, 'transcript.json'), metrics: await metricsOf(c) }) };
    golden(c, 'expected-local-report.json', await localReport.run({ results } as Parameters<typeof localReport.run>[0]));
  });
});
