import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'safari16',
  },
  server: {
    port: 5199,
    strictPort: true,
  },
});
