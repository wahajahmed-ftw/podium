import type { Bridge } from '@shared/bridge-contract/bridge-contract';

declare global {
  interface Window {
    bridge: Bridge;
  }
}

/** The preload's window.bridge, typed: the renderer's only way to reach main. */
export const bridge = (): Bridge => window.bridge;
