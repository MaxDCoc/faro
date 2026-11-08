import react from '@vitejs/plugin-react';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const api = process.env.FARO_API_URL ?? 'http://localhost:8787';
const repoRoot = resolve(import.meta.dirname, '../..');

// node_modules can be a link to another drive on small disks; the dev server must be allowed to read it.
const nodeModules = realpathSync(resolve(repoRoot, 'node_modules'));

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
    fs: { allow: [repoRoot, nodeModules] },
    // In development the browser talks to Vite, and Vite forwards API calls (including the SSE stream).
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/docs': { target: api, changeOrigin: true },
      '/healthz': { target: api, changeOrigin: true },
    },
  },
});
