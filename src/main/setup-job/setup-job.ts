import type { SetupPart, SetupProgress } from '@shared/bridge-contract/bridge-contract';

/** Free space each part needs: the packages' download, uv's unpacked cache and the virtualenv; the model's 1.5 GB of files. */
const NEEDS_BYTES: Record<SetupPart, number> = { packages: 3e9, model: 1.6e9 };
/** Each part's share of the bar when both run, by how long they take: about 250 MB of packages to fetch and unpack, then 1.5 GB of model. */
const SHARE: Record<SetupPart, number> = { packages: 0.2, model: 0.8 };

/** What a failed part tells the user; the tool's own output goes to the log only. */
const FAILED: Record<SetupPart, string> = {
  packages: "Couldn't finish installing the transcriber's packages. Check your internet connection, then try again.",
  model: "Couldn't finish downloading the transcription model. Check your internet connection, then try again. It picks up where it stopped.",
};

const UNITS: Record<string, number> = { B: 1, KiB: 2 ** 10, MiB: 2 ** 20, GiB: 2 ** 30 };

/**
 * uv sync, piped, names each download over 1 MiB with its size ("Downloading torch (132.1MiB)", then " Downloaded torch"):
 * the share of those bytes fetched, up to 0.9 (installing is the rest). Smaller packages and a warm cache report nothing.
 */
export function packagesMeter(): (line: string) => number | undefined {
  const sizes = new Map<string, number>();
  let [announced, fetched] = [0, 0];
  return (line) => {
    const start = /^Downloading (\S+) \(([\d.]+)(B|KiB|MiB|GiB)\)$/.exec(line);
    if (start) {
      const bytes = Number(start[2]) * UNITS[start[3]];
      sizes.set(start[1], bytes);
      announced += bytes;
    }
    const end = /^Downloaded (\S+)$/.exec(line);
    if (end) fetched += sizes.get(end[1]) ?? 0;
    return start || end ? (announced ? (0.9 * fetched) / announced : 0) : undefined;
  };
}

/** coach_sidecar.download prints {"done", "total"} byte counts as JSON lines. */
export function modelMeter(line: string): number | undefined {
  if (!line.startsWith('{')) return undefined;
  try {
    const { done, total } = JSON.parse(line) as { done?: unknown; total?: unknown };
    return typeof done === 'number' && typeof total === 'number' && total > 0 ? done / total : undefined;
  } catch {
    return undefined;
  }
}

export interface SetupJobDeps {
  /** What is still missing. The model can only be checked once the packages are in, so missing packages imply the model too. */
  needs(): Promise<Record<SetupPart, boolean>>;
  freeBytes(): Promise<number>;
  /** Extra space the packages need on top of NEEDS_BYTES (Windows' NVIDIA build of PyTorch is several GB bigger). */
  extraPackageBytes?(): Promise<number>;
  /** Runs one part's command, handing over each output line; rejects when it fails (main logs why) or `signal` aborts it. */
  run(part: SetupPart, onLine: (line: string) => void, signal: AbortSignal): Promise<void>;
  emit(progress: SetupProgress): void;
}

const gb = (bytes: number) => (bytes / 1e9).toFixed(1);

/**
 * Installs the transcriber's packages, then downloads its model, as one job with one progress value. Starting it while it runs
 * joins the run under way. Cancel stops the running command; what it had fetched stays in uv's and Hugging Face's caches, so
 * the next start resumes from there.
 */
export function createSetupJob(deps: SetupJobDeps) {
  let current: Promise<void> | undefined;
  let abort: AbortController | undefined;

  const go = async (signal: AbortSignal) => {
    const need = await deps.needs();
    const parts = (['packages', 'model'] as const).filter((p) => need[p]);
    if (!parts.length) return;
    const required = parts.reduce((sum, p) => sum + NEEDS_BYTES[p], 0) + (need.packages ? ((await deps.extraPackageBytes?.()) ?? 0) : 0);
    const free = await deps.freeBytes();
    if (free < required)
      throw new Error(
        `Setting up needs about ${gb(required)} GB free, and this computer has ${gb(free)} GB (Finder may count more as available). Free up some space, then try again.`,
      );
    const total = parts.reduce((sum, p) => sum + SHARE[p], 0);
    let [base, shown, text] = [0, 0, ''];
    for (const part of parts) {
      if (signal.aborted) throw new Error('Cancelled');
      const meter = part === 'packages' ? packagesMeter() : modelMeter;
      const onLine = (line: string) => {
        const share = meter(line);
        if (share === undefined) text = line; // byte counts move the bar; anything else is the line shown
        // Never backwards, and never 100 % until the last part has finished.
        shown = Math.max(shown, Math.min((base + SHARE[part] * Math.min(share ?? 0, 1)) / total, 0.99));
        deps.emit({ part, fraction: shown, line: text });
      };
      try {
        await deps.run(part, onLine, signal);
      } catch {
        throw new Error(signal.aborted ? 'Cancelled' : FAILED[part]);
      }
      base += SHARE[part];
    }
    deps.emit({ part: parts.at(-1)!, fraction: 1, line: 'Done' });
  };

  const job = {
    /** Resolves when everything is installed; rejects with a plain reason, or 'Cancelled'. */
    start(): Promise<void> {
      // Try again straight after a cancel: wait for the cancelled run to stop, then start afresh rather than join it.
      if (current && abort?.signal.aborted) return current.catch(() => {}).then(() => job.start());
      if (current) return current;
      const controller = (abort = new AbortController());
      return (current = go(controller.signal).finally(() => {
        current = undefined;
        abort = undefined;
      }));
    },
    cancel(): void {
      abort?.abort();
    },
  };
  return job;
}
