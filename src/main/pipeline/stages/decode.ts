import path from 'node:path';
import { z } from 'zod';
import { RECORDING } from '@main/session-store/session-store';
import type { Stage } from '../pipeline';

const Decoded = z.strictObject({ durationMs: z.int().min(0) });

/** Sidecar decode (PyAV): recording.webm → audio.wav (16 kHz mono). Its result, the decoded length, is what every later rule trusts. */
export const decode: Stage<'decode'> = {
  name: 'decode',
  inputs: [RECORDING],
  output: 'audio.json',
  version: async () => 'decode-v1',
  run: async ({ dir, sidecar, signal }) =>
    Decoded.parse(await sidecar.call('decode', { input: path.join(dir, RECORDING), output: path.join(dir, 'audio.wav') }, signal)),
};
