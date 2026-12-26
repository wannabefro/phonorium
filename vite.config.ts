import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const crossOriginHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  base: '/',
  server: {
    host: '127.0.0.1',
    port: 4173,
    headers: crossOriginHeaders,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    headers: crossOriginHeaders,
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        bench: resolve(import.meta.dirname, 'bench/index.html'),
        archive: resolve(import.meta.dirname, 'archive/index.html'),
        xray: resolve(import.meta.dirname, 'xray/index.html'),
      },
    },
  },
});
