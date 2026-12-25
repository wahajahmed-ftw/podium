// Types for forge.config.mts, which imports the plain-JS script.
export const UV_VERSION: string;
export function fetchUv(target: string, opts?: { dest?: string; download?: (url: string) => Promise<Buffer> }): Promise<string>;
