import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    base: './',
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/ai-review': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
        '/preflight-ocr': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
        '/gif-export': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
        '/video-info': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
        '/video-frame-png': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
        '/video-gif': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
      },
    },
  };
});
