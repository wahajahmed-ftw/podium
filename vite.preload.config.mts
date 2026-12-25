import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({ resolve: { tsconfigPaths: true } }); // the @core/… aliases, defined once in tsconfig.json
