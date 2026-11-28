import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const apiProxyTarget = process.env.PDF_API_PROXY_TARGET || 'http://127.0.0.1:8080';
  return {
    base: './',
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // Tailscale MagicDNS hostname used to open the dev server from another PC.
      // Keep this exact instead of enabling every Host header.
      allowedHosts: [
        'koohawn.tail8458b1.ts.net',
      ],
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/ai-review': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/preflight-ocr': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/gif-export': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/video-info': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/video-frame-png': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/video-gif': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/assistant': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/image-process': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/preview-illustrator': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/process-outline': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/compare-pdfs': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/compare-status': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/quick-render': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/video-gif-progress': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/video-gif-export': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
      },
    },
  };
});
