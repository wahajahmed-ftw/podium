import { execFileText, type Exec } from '@main/claude-runner/claude-runner';
import { system32 } from '@main/kill-tree/kill-tree';

export type TorchExtra = 'cpu' | 'cu128';

/**
 * The uv extra (sidecar/pyproject.toml) for Windows' PyTorch build: the CUDA 12.8 one only when the first NVIDIA GPU
 * can run it (compute capability 7.0 or newer; CUDA 12.8 wheels dropped GTX 10xx and older) and its driver is R570 or
 * newer; else the processor one, so nobody downloads 3 GB that can't run. Undefined elsewhere: the Mac uses PyPI's torch.
 * Pass it as `--extra <it>` to every `uv sync`, the --check one too, or the check sees the wrong torch.
 */
export async function torchExtra(platform: NodeJS.Platform = process.platform, exec: Exec = execFileText): Promise<TorchExtra | undefined> {
  if (platform !== 'win32') return undefined;
  try {
    // "8.6, 572.16" per GPU. A driver too old to know compute_cap fails here, which is the processor build too.
    const out = await exec(system32('nvidia-smi.exe'), ['--query-gpu=compute_cap,driver_version', '--format=csv,noheader']);
    const [cap, driver] = out.trim().split(/\r?\n/)[0].split(',').map(parseFloat);
    return cap >= 7 && driver >= 570 ? 'cu128' : 'cpu';
  } catch {
    return 'cpu'; // no NVIDIA driver
  }
}
