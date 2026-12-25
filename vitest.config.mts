import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true }, // the @shared/… aliases, defined once in tsconfig.json
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.ts', 'scripts/**/*.test.mjs'],
    testTimeout: 20_000, // some tests start real processes, which is slow on a busy machine or in CI
  },
});
