import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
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
