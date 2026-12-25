import path from 'node:path';
import { z } from 'zod';
import { Transcript } from '@shared/bridge-contract/bridge-contract';
import { TOO_SHORT_MS } from '@core/thresholds/thresholds';
import type { Stage } from '../pipeline';

const Engine = z.object({ engine: z.string(), model: z.string(), backend: z.string() });

/** Sidecar CrisperWhisper on audio.wav. Too-short speeches (by decoded length) are never transcribed. */
export const transcribe: Stage<'transcribe'> = {
  name: 'transcribe',
  inputs: ['audio.wav'],
  output: 'transcript.json',
  // The key changes with the engine or model, so switching either re-transcribes.
  version: async ({ sidecar, signal }) => {
    const { engine, model, backend } = Engine.parse(await sidecar.call('health', {}, signal));
    return `transcribe-v1|${engine}|${model}|${backend}`;
  },
  skip: ({ decode }) => (decode!.durationMs < TOO_SHORT_MS ? 'Too short to analyse (under 15 s)' : undefined),
  run: async ({ dir, sidecar, signal }) => Transcript.parse(await sidecar.call('transcribe', { input: path.join(dir, 'audio.wav') }, signal)),
};
