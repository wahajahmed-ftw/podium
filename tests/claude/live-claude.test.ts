import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { coachPayload, EFFORT, Feedback, FEEDBACK_SCHEMA, MODEL, SYSTEM_PROMPT, validateFeedback } from '@core/coaching/coaching';
import { topicTitle } from '@core/topics/topics';
import { createClaudeRunner, execFileText, resolveBinary } from '@main/claude-runner/claude-runner';

const fixture = (file: string) => JSON.parse(readFileSync(path.join(__dirname, '../fixtures/dashboards-flag', file), 'utf8'));

// Opt-in only: it spends your Claude plan's limits. RUN_CLAUDE=1 npx vitest run tests/claude (CLAUDE_RAW_OUT=<file> keeps the raw result).
describe.skipIf(process.env.RUN_CLAUDE !== '1')('live claude -p on your Claude plan', () => {
  it('coaches the dashboards-flag speech: the answer fits the schema and validation keeps a strength or a fix', async () => {
    const { words } = fixture('transcript.json');
    const prompt = coachPayload({
      mode: 'off-the-cuff',
      topic: topicTitle('placeholder'), // a speech that was coached live
      speechSecs: 60,
      words,
      metrics: fixture('expected-metrics.json'),
      localReport: fixture('expected-local-report.json'),
    });
    const bin = await resolveBinary('claude', undefined, { exec: execFileText, exists: existsSync });
    const claude = createClaudeRunner({ bin: async () => bin, cwd: mkdtempSync(path.join(tmpdir(), 'coach-live-')) });
    const started = Date.now();
    const run = await claude.run({ prompt, system: SYSTEM_PROMPT, schema: FEEDBACK_SCHEMA, model: MODEL, effort: EFFORT });
    console.log('live claude', { outcome: run.outcome, wallMs: Date.now() - started, ...run.stats });
    if (process.env.CLAUDE_RAW_OUT && run.raw) writeFileSync(process.env.CLAUDE_RAW_OUT, run.raw);
    if (run.outcome !== 'ok') throw new Error(`${run.outcome}: ${run.message}`);
    const { feedback, dropped } = validateFeedback(Feedback.parse(run.output), words);
    console.log('dropped', dropped, 'ratings', feedback.ratings);
    expect(feedback.strength ?? feedback.fixes[0]).toBeTruthy();
  }, 150_000);
});
