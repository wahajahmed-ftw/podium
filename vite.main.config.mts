import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
  resolve: { tsconfigPaths: true }, // the @core/… aliases, defined once in tsconfig.json
  build: { rollupOptions: { external: ['better-sqlite3'] } }, // native: loaded from node_modules at runtime, never bundled
});
