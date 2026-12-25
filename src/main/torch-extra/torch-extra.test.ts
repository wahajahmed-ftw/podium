import { describe, expect, it } from 'vitest';
import { torchExtra } from './torch-extra';

const smi = (out: string) => async () => out;

describe('torchExtra', () => {
  it('on Windows picks the CUDA build for a Turing-or-newer GPU on an R570+ driver, asking System32 nvidia-smi', async () => {
    const calls: string[] = [];
    const exec = async (cmd: string) => (calls.push(cmd), '8.6, 572.16\r\n');
    expect(await torchExtra('win32', exec)).toBe('cu128');
    expect(calls[0]).toMatch(/\\System32\\nvidia-smi\.exe$/i);
    expect(await torchExtra('win32', smi('12.0, 581.42\r\n7.5, 581.42\r\n'))).toBe('cu128');
  });
  it('on Windows picks the processor build for a GTX 10xx, an old driver, unreadable output or no NVIDIA driver', async () => {
    expect(await torchExtra('win32', smi('6.1, 572.16\r\n'))).toBe('cpu');
    expect(await torchExtra('win32', smi('8.6, 552.44\r\n'))).toBe('cpu');
    expect(await torchExtra('win32', smi('Field "compute_cap" is not a valid field to query.\r\n'))).toBe('cpu');
    expect(await torchExtra('win32', async () => { throw new Error('ENOENT'); })).toBe('cpu');
  });
  it('on a Mac picks no extra and runs nothing', async () => {
    expect(await torchExtra('darwin', async () => { throw new Error('should not run'); })).toBeUndefined();
  });
});
