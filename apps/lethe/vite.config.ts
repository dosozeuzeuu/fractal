import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// bb.js proves with WebAssembly threads, which need a cross-origin isolated page.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react()],
  // LETHE_API_DEV=http://127.0.0.1:8788 serves api/*.js locally (scripts/api-dev.mjs)
  server: { headers: isolation, proxy: process.env.LETHE_API_DEV ? { '/api': process.env.LETHE_API_DEV } : undefined },
  preview: { headers: isolation },
  optimizeDeps: {
    exclude: ['@aztec/bb.js', '@noir-lang/noir_js', '@noir-lang/acvm_js', '@noir-lang/noirc_abi'],
    esbuildOptions: { target: 'esnext' },
  },
  build: { target: 'esnext' },
  worker: { format: 'es' },
});
