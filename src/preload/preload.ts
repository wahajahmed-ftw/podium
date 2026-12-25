// Sandboxed and tiny: exposes window.bridge only. Main validates every request and checks the sender.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bridge } from '@shared/bridge-contract/bridge-contract';

const bridge: Bridge = {
  invoke: (command, ...request) => ipcRenderer.invoke(command, ...request),
  on: (event, listener) => {
    const handler = (_e: IpcRendererEvent, payload: Parameters<typeof listener>[0]) => listener(payload);
    ipcRenderer.on(event, handler);
    return () => void ipcRenderer.removeListener(event, handler);
  },
};

contextBridge.exposeInMainWorld('bridge', bridge);
