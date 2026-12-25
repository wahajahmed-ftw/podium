import { composeLocalReport, LOCAL_REPORT_VERSION } from '@core/local-report/local-report';
import { THRESHOLDS_VERSION } from '@core/thresholds/thresholds';
import type { Stage } from '../pipeline';

/** Tier 1: strength, fixes and next focus from the metrics, all on this Mac. A too-short speech gets its one fix. */
export const localReport: Stage<'localReport'> = {
  name: 'localReport',
  inputs: ['audio.json', 'transcript.json', 'metrics.json'],
  output: 'local-report.json',
  // The composer reads thresholds too (too short, pace bands), so a bump rebuilds the report even where metrics.json is absent.
  version: async () => `local-report-v${LOCAL_REPORT_VERSION}|thresholds-v${THRESHOLDS_VERSION}`,
  run: async ({ results: { decode, transcribe, metrics } }) =>
    composeLocalReport({ durationMs: decode!.durationMs, words: transcribe?.words ?? [], metrics: metrics ?? null }),
};
