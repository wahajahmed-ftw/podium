import { defineConfig } from '@playwright/test';

// Runs against the unpackaged production build in .vite/ (`npm run e2e` builds it); fuses block Playwright on the packaged app.
export default defineConfig({ testDir: 'tests/e2e', timeout: 30_000, workers: 1 });
