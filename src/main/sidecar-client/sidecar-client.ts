import type { ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { AppStatus, Check } from '@shared/bridge-contract/bridge-contract';
import { killTree } from '@main/kill-tree/kill-tree';
import type { Logger } from '@main/logger/logger';

/** Ready means uv is found (the packaged app bundles it), the Python environment is installed and the sidecar says its model is downloaded. */
export function sidecarStatus(uv: string | null, env: Check, model: Check): AppStatus['sidecar'] {
  const parts = { uv: uv ? { ok: true, path: uv } : { ok: false, reason: 'uv not found. Install with: brew install uv' }, env, model };
  const reasons = [parts.uv.reason, env.reason, model.reason].filter(Boolean);
  return reasons.length ? { ok: false, reason: reasons.join(' '), ...parts } : { ok: true, ...parts };
}

export type SidecarOp = 'health' | 'decode' | 'transcribe' | 'signal';
/** The parts of a ChildProcess the client uses (stdio as pipes; stderr goes to logs/sidecar.log in main.ts). */
export type SidecarProcess = Pick<ChildProcess, 'pid' | 'kill' | 'exitCode' | 'signalCode' | 'on'> & { stdin: Writable; stdout: Readable };

export interface SidecarClient {
  call<T = unknown>(op: SidecarOp, args?: object, signal?: AbortSignal): Promise<T>;
  /** Ends stdin; the sidecar exits when it sees that. */
  close(): void;
}

/**
 * One long-lived sidecar, started on the first call. Requests carry ids; replies are matched by id.
 * A cancelled call rejects at once and its late reply is dropped. The sidecar is stopped too, because it is busy with
 * the abandoned work and would hold up the next job; the next call starts a fresh one.
 */
export function createSidecarClient(start: () => Promise<SidecarProcess>, log: Logger, killAfterMs = 3_000): SidecarClient {
  let proc: Promise<SidecarProcess> | undefined;
  let nextId = 1;
  const pending = new Map<number, { child: SidecarProcess; resolve(v: unknown): void; reject(e: Error): void }>();

  const onLine = (line: string) => {
    let reply: { id?: number; ok?: boolean; result?: unknown; error?: string };
    try {
      reply = JSON.parse(line);
    } catch {
      return log.warn('sidecar wrote a non-JSON line', { line: line.slice(0, 200) });
    }
    const p = reply.id === undefined ? undefined : pending.get(reply.id);
    if (!p) return log.info('dropped a sidecar reply nobody is waiting for', { id: reply.id });
    pending.delete(reply.id!);
    if (reply.ok) p.resolve(reply.result);
    else p.reject(new Error(reply.error ?? 'Sidecar error'));
  };

  const ensure = (): Promise<SidecarProcess> => {
    if (proc) return proc;
    const started = start().then((child) => {
      let buffer = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        lines.filter((l) => l.trim()).forEach(onLine);
      });
      // Only this process's calls fail; a fresh sidecar may already be serving newer ones.
      const gone = (why: string) => {
        if (proc === started) proc = undefined;
        for (const [id, p] of pending) {
          if (p.child !== child) continue;
          pending.delete(id);
          p.reject(new Error(`Sidecar ${why}`));
        }
      };
      child.stdin.on('error', (err) => log.warn('sidecar stdin closed', err)); // EPIPE after a crash must not crash main
      child.on('exit', (code, signal) => gone(`exited (${signal ?? code})`));
      child.on('error', (err) => gone(`failed: ${err.message}`));
      return child;
    });
    started.catch(() => {
      if (proc === started) proc = undefined; // a failed start is retried by the next call
    });
    return (proc = started);
  };

  const stop = (child: SidecarProcess, started: Promise<SidecarProcess>) => {
    if (proc === started) proc = undefined;
    child.stdin.end(); // if uv is SIGKILLed, its python child still exits on EOF
    killTree(child, 'SIGTERM'); // on Windows this already ends uv and its Python child
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL');
    }, killAfterMs).unref?.();
  };

  return {
    async call<T>(op: SidecarOp, args: object = {}, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) throw new Error('Cancelled');
      const started = ensure();
      const child = await started;
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => {
          pending.delete(id);
          reject(new Error('Cancelled'));
          stop(child, started);
        };
        const done = () => signal?.removeEventListener('abort', onAbort);
        pending.set(id, { child, resolve: (v) => (done(), resolve(v as T)), reject: (e) => (done(), reject(e)) });
        signal?.addEventListener('abort', onAbort, { once: true });
        child.stdin.write(`${JSON.stringify({ id, op, args })}\n`);
      });
    },
    close() {
      void proc?.then((child) => child.stdin.end());
    },
  };
}
