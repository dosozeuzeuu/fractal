import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// A Chrome extension (Manifest V3). Everything the wallet runs is bundled into dist/: no remote code,
// no inline scripts (MV3's default content security policy allows neither). The code is left
// unminified so Chrome Web Store reviewers can read it as written.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
});
