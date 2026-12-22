import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const buildOutDir = process.env.WEB_BUILD_OUT_DIR || 'dist';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: buildOutDir,
    emptyOutDir: true,
  },
  server: {
    port: 5174,
    strictPort: true,
    allowedHosts: ['.monkeycode-ai.live'],
    proxy: {
      '/api': 'http://localhost:5173',
    },
  },
});
