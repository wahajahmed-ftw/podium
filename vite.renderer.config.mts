import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type ConfigEnv, type Plugin } from 'vite';

const root = resolve(import.meta.dirname, 'src/renderer');

// Dev server only: React Fast Refresh injects an inline script, CSS arrives as style tags and HMR uses a websocket. The built page keeps the strict CSP.
const devCsp: Plugin = {
  name: 'coach:dev-csp',
  apply: 'serve',
  transformIndexHtml: (html) =>
    html
      .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
      .replace("connect-src 'self'", "connect-src 'self' ws://localhost:*; style-src 'self' 'unsafe-inline'"),
};

// The face model and WASM are served from public/mediapipe/ (gitignored; scripts/fetch-mediapipe.mjs puts them there on npm install).
const mediapipe: Plugin = {
  name: 'coach:mediapipe-assets',
  buildStart() {
    for (const file of ['face_landmarker.task', 'wasm/vision_wasm_module_internal.js', 'wasm/vision_wasm_module_internal.wasm'])
      if (!existsSync(resolve(root, 'public/mediapipe', file))) this.error(`public/mediapipe/${file} is missing: run npm install (or node scripts/fetch-mediapipe.mjs)`);
  },
};

// https://vitejs.dev/config
export default defineConfig((env) => ({
  root,
  plugins: [react(), devCsp, mediapipe],
  worker: { format: 'es' }, // the face worker imports MediaPipe's ES-module WASM loader
  resolve: { tsconfigPaths: true }, // the @shared/… aliases, defined once in tsconfig.json
  build: {
    outDir: resolve(import.meta.dirname, '.vite/renderer', (env as ConfigEnv<'renderer'>).forgeConfigSelf.name!), // Forge's default is relative to root
    emptyOutDir: true,
  },
}));
