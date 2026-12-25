import { useEffect, useState } from 'react';
import type { AppStatus, Check, MediaAccess } from '@shared/bridge-contract/bridge-contract';
import { bridge } from '../../bridge/bridge';

type RowState = 'ready' | 'not-ready' | 'not-asked';
export interface Row {
  name: string;
  state: RowState;
  detail: string;
  /** The one-time setup job (packages, then model), offered once what it needs is there. */
  action?: { label: string };
}

const LABEL: Record<RowState, string> = { ready: 'Ready', 'not-ready': 'Not ready', 'not-asked': 'Not asked yet' };
const PILL: Record<RowState, string> = { ready: 'good', 'not-ready': 'flag', 'not-asked': '' };

const tool = (name: string, c: Check): Row =>
  c.ok ? { name, state: 'ready', detail: c.path ?? '' } : { name, state: 'not-ready', detail: c.reason ?? 'Not ready' };

function media(name: 'Microphone' | 'Camera', access: MediaAccess, beforeAsked: string): Row {
  if (access === 'granted') return { name, state: 'ready', detail: 'Allowed' };
  if (access === 'not-determined') return { name, state: 'not-asked', detail: beforeAsked };
  if (access === 'unknown') return { name, state: 'not-ready', detail: 'macOS did not report a status.' };
  return { name, state: 'not-ready', detail: `Blocked. Allow Podium in System Settings › Privacy & Security › ${name}.` };
}

const offer = (row: Row, can: boolean, label: string): Row => (row.state === 'not-ready' && can ? { ...row, action: { label } } : row);

export const setupRows = (s: AppStatus): Row[] => [
  tool('Claude', s.claude),
  tool('uv', s.sidecar.uv),
  offer(tool('Transcriber', s.sidecar.env), s.sidecar.uv.ok, 'Set up transcriber'),
  s.sidecar.model.ok
    ? { name: 'Transcription model', state: 'ready', detail: `Downloaded (${s.sidecar.model.path})` }
    : offer(tool('Transcription model', s.sidecar.model), s.sidecar.uv.ok && s.sidecar.env.ok, 'Download model'),
  tool('Face tracking files', s.faceFiles),
  media('Microphone', s.media.mic, 'macOS asks the first time you record.'),
  media('Camera', s.media.camera, 'Optional. macOS asks only when you turn the camera on.'),
];

/** `running`: the setup job, started from row `name`, with its progress and latest output line; `failed`: its last error. */
export interface ActionState {
  running?: { name: string; fraction: number; line: string };
  failed?: { name: string; message: string };
  onAction(name: string): void;
}

export function SetupList({ rows, actions }: { rows: Row[]; actions?: ActionState }) {
  return (
    <ul className="setup-list">
      {rows.map((r) => (
        <li key={r.name}>
          <span className="name">{r.name}</span>
          <span className={`state pill ${PILL[r.state]}`}>{LABEL[r.state]}</span>
          <span className="detail">{r.detail}</span>
          {r.action && actions && (
            <span className="action">
              <button type="button" className="btn" disabled={!!actions.running} onClick={() => actions.onAction(r.name)}>
                {actions.running?.name === r.name ? 'Working…' : r.action.label}
              </button>
              {actions.running?.name === r.name && (
                <span role="status">{`${Math.floor(actions.running.fraction * 100)}% · ${actions.running.line || 'Starting…'}`}</span>
              )}
              {actions.failed?.name === r.name && <span role="alert">{actions.failed.message}</span>}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function SetupCheck() {
  const [status, setStatus] = useState<AppStatus>();
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState<ActionState['running']>();
  const [failed, setFailed] = useState<ActionState['failed']>();
  const load = () => bridge().invoke('app.getStatus').then(setStatus, (err: unknown) => setError(message(err)));
  useEffect(() => {
    void load();
    return bridge().on('setup.progress', ({ fraction, line }) => setRunning((r) => (r ? { ...r, fraction, line } : r))); // none after it ends
  }, []);
  const onAction = (name: string) => {
    setRunning({ name, fraction: 0, line: '' });
    setFailed(undefined);
    bridge()
      .invoke('setup.run')
      .catch((err: unknown) => setFailed({ name, message: message(err) }))
      .finally(() => {
        setRunning(undefined);
        void load();
      });
  };
  return (
    <main className="screen setup">
      <div className="page-title">
        <h1>Setup check</h1>
        <p className="muted">What Podium needs on this Mac, and how to fix anything that isn’t ready.</p>
      </div>
      {error ? <p role="alert">Could not run the check: {error}</p> : status ? <SetupList rows={setupRows(status)} actions={{ running, failed, onAction }} /> : <p role="status">Checking…</p>}
    </main>
  );
}
