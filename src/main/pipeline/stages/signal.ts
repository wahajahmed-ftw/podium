import path from 'node:path';
import { z } from 'zod';
import type { Stage } from '../pipeline';
import { transcribe } from './transcribe';

// The sidecar's analysis parameters: they are the cache key, so changing one re-measures.
const PARAMS = { rmsHopMs: 50, f0HopMs: 10, fminHz: 65, fmaxHz: 400 };

export const Signal = z.strictObject({
  rmsHopMs: z.literal(PARAMS.rmsHopMs),
  rms: z.array(z.number().min(0)),
  f0HopMs: z.literal(PARAMS.f0HopMs),
  f0: z.array(z.number().positive().nullable()),
});
export type Signal = z.infer<typeof Signal>;

/** Sidecar RMS + pYIN f0 on audio.wav, alongside transcribe. Optional: a failure leaves pauses and pitch null, not the report. */
export const signal: Stage<'signal'> = {
  name: 'signal',
  inputs: ['audio.wav'],
  output: 'signal.json',
  optional: true,
  version: async () => `signal-v1|${JSON.stringify(PARAMS)}`,
  skip: transcribe.skip,
  run: async ({ dir, sidecar, signal: abort }) => Signal.parse(await sidecar.call('signal', { input: path.join(dir, 'audio.wav'), ...PARAMS }, abort)),
};
