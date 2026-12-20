import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  plugins: [react()],
  css: { postcss: path.join(here, 'postcss.config.cjs') },
  resolve: { alias: { '@shared': path.resolve(here, '../shared') } },
  build: { outDir: path.resolve(here, '../dist'), emptyOutDir: true },
  server: {
    host: '0.0.0.0',
    port: 5173,
    fs: { allow: [path.resolve(here, '..')] },
    proxy: {
      '/ws': { target: 'http://localhost:8787', ws: true },
      '/api': 'http://localhost:8787',
    },
  },
});
