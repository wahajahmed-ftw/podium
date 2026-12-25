import { builtinModules } from 'node:module';
import tseslint from 'typescript-eslint';

// Import boundaries between the src/ folders. Cross-folder imports use the @core/… aliases; the relative pattern catches `../../main/…` escapes.
const NODE = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)].map((name) => ({ name, message: 'Node is main-only.' }));
const ELECTRON = { name: 'electron', message: 'electron is for main and preload only.' };
const folders = (names, message) => [
  { regex: `^@(${names})/`, message },
  { regex: `^(\\.\\./)+(${names})(/|$)`, message },
];
const only = (allowed, message) => ({ regex: `^(?!(${allowed}))`, message });
const restrict = (files, paths, patterns) => ({ files, rules: { 'no-restricted-imports': ['error', { paths, patterns }] } });

export default tseslint.config(
  { ignores: ['.vite/', 'out/', 'src/renderer/public/mediapipe/', 'node_modules/', 'sidecar/', 'playwright-report/', 'test-results/'] },
  ...tseslint.configs.recommended,
  restrict(['src/core/**'], [], [
    only('zod$|vitest$|@core/|\\.', 'core/ imports only zod and other core/ modules.'),
    ...folders('main|preload|renderer|shared', 'core/ imports only zod and other core/ modules.'),
  ]),
  restrict(['src/shared/**'], [], [
    only('zod$|vitest$|@core/|@shared/|\\.', 'shared/ imports only zod, core/ and shared/.'),
    ...folders('main|preload|renderer', 'shared/ imports only zod, core/ and shared/.'),
  ]),
  restrict(['src/main/**'], [], folders('preload|renderer', 'main/ never imports preload/ or renderer/.')),
  restrict(['src/preload/**'], [], [
    only('electron$|@shared/|\\.', 'preload/ imports only shared/ and electron.'),
    ...folders('core|main|renderer', 'preload/ imports only shared/ and electron.'),
  ]),
  restrict(['src/renderer/**'], [...NODE, ELECTRON], [
    { regex: '^node:', message: 'Node is main-only.' },
    ...folders('main|preload', 'renderer/ never imports main/ or preload/.'),
  ]),
);
