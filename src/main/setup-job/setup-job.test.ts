import { describe, expect, it } from 'vitest';
import type { SetupPart, SetupProgress } from '@shared/bridge-contract/bridge-contract';
import { createSetupJob, packagesMeter, type SetupJobDeps } from './setup-job';

// What `uv sync` (piped) and coach_sidecar.download print, in order.
const UV_LINES = [
  'Resolved 66 packages in 3ms',
  'Downloading tokenizers (3.0MiB)',
  'Downloading torch (132.1MiB)',
  'Downloaded tokenizers',
  'Downloading scipy (19.5MiB)', // a later announcement shrinks the share fetched so far
  'Downloaded scipy',
  'Downloaded torch',
  'Prepared 66 packages in 12.3s',
  'Installed 66 packages in 900ms',
];
const MODEL_LINES = ['Downloading the transcription model (1.5 GB)', '{"done": 0, "total": 1000}', '{"done": 400, "total": 1000}', '{"done": 1000, "total": 1000}'];
const OUTPUT: Record<SetupPart, string[]> = { packages: UV_LINES, model: MODEL_LINES };

function fake(over: Partial<SetupJobDeps> = {}) {
  const events: SetupProgress[] = [];
  const runs: SetupPart[] = [];
  const deps: SetupJobDeps = {
    needs: async () => ({ packages: true, model: true }),
    freeBytes: async () => 100e9,
    run: async (part, onLine) => {
      runs.push(part);
      OUTPUT[part].forEach(onLine);
    },
    emit: (p) => events.push(p),
    ...over,
  };
  return { job: createSetupJob(deps), events, runs };
}

describe('packagesMeter', () => {
  it("reads uv's download sizes into the share of bytes fetched, leaving the last tenth for installing", () => {
    const meter = packagesMeter();
    expect(meter('Downloading torch (90.0MiB)')).toBe(0);
    expect(meter('Downloading numpy (10240.0KiB)')).toBe(0);
    expect(meter('Downloaded numpy')).toBeCloseTo(0.09);
    expect(meter('Installed 66 packages in 900ms')).toBeUndefined();
    expect(packagesMeter()('Downloaded numpy')).toBe(0); // an end with no start seen must not freeze the bar at NaN
  });
});

describe('createSetupJob', () => {
  it('runs packages then model as one bar that never goes back and reaches 100 % only when both are done', async () => {
    const { job, events, runs } = fake();
    await job.start();
    expect(runs).toEqual(['packages', 'model']);
    const fractions = events.map((e) => e.fraction);
    fractions.forEach((f, i) => expect(f).toBeGreaterThanOrEqual(fractions[i - 1] ?? 0));
    expect(fractions.slice(0, -1).every((f) => f < 1)).toBe(true);
    expect(events.at(-1)).toEqual({ part: 'model', fraction: 1, line: 'Done' });
    // The model is most of the wait: the packages part ends at a fifth of the bar.
    expect(Math.max(...events.filter((e) => e.part === 'packages').map((e) => e.fraction))).toBeCloseTo(0.18);
    expect(events.find((e) => e.line === '{"done": 400, "total": 1000}')).toBeUndefined(); // byte counts move the bar, not the text
    expect(events.find((e) => e.part === 'model' && e.fraction > 0.5)).toMatchObject({ line: 'Downloading the transcription model (1.5 GB)' });
  });

  it('gives the whole bar to the model when only the model is missing, and does nothing when nothing is', async () => {
    const onlyModel = fake({ needs: async () => ({ packages: false, model: true }) });
    await onlyModel.job.start();
    expect(onlyModel.runs).toEqual(['model']);
    expect(onlyModel.events.find((e) => e.fraction > 0)?.fraction).toBeCloseTo(0.4);
    const ready = fake({ needs: async () => ({ packages: false, model: false }) });
    await ready.job.start();
    expect([ready.runs, ready.events]).toEqual([[], []]);
  });

  it('checks free space first and says how much it needs', async () => {
    const { job, runs } = fake({ freeBytes: async () => 2.04e9 });
    await expect(job.start()).rejects.toThrow('Setting up needs about 4.6 GB free, and this computer has 2.0 GB');
    expect(runs).toEqual([]);
  });
  it('asks for the bigger NVIDIA build on top, but only when the packages still need installing', async () => {
    await expect(fake({ freeBytes: async () => 8e9, extraPackageBytes: async () => 5e9 }).job.start()).rejects.toThrow('needs about 9.6 GB free');
    const modelOnly = fake({ freeBytes: async () => 2e9, extraPackageBytes: async () => 5e9, needs: async () => ({ packages: false, model: true }) });
    await expect(modelOnly.job.start()).resolves.toBeUndefined();
    expect(modelOnly.runs).toEqual(['model']);
  });

  it("says in plain words which part failed, never the tool's own output", async () => {
    const { job } = fake({
      run: async (part) => {
        if (part === 'model') throw new Error('python failed (exit 1). huggingface_hub.errors.LocalEntryNotFoundError: dns error');
      },
    });
    await expect(job.start()).rejects.toThrow(/^Couldn't finish downloading the transcription model\. Check your internet connection/);
  });

  it('joins a run under way; a start straight after a cancel waits for it to stop, then runs again from the top', async () => {
    const runs: SetupPart[] = [];
    let block = true;
    const { job } = fake({
      run: (part, _onLine, signal) => {
        runs.push(part);
        if (!block) return Promise.resolve();
        // The killed command takes a moment to exit, and its failure must read as a cancel, not as "couldn't finish".
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => setTimeout(() => reject(new Error('uv sync failed (SIGTERM)')), 5)));
      },
    });
    const first = job.start();
    expect(job.start()).toBe(first);
    await new Promise((r) => setTimeout(r, 0)); // let it reach the packages part
    job.cancel();
    block = false;
    const again = job.start();
    await expect(first).rejects.toThrow(/^Cancelled$/);
    await again;
    expect(runs).toEqual(['packages', 'packages', 'model']);
  });
});
