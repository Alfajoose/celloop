import { defineConfig } from 'vite';

// Builds the standalone runtime that HTML5 Canvas publishes embed.
export default defineConfig({
  build: {
    lib: {
      entry: 'src/player/entry.ts',
      name: 'CelLoopPlayerBundle',
      formats: ['iife'],
      fileName: () => 'celloop-player.js',
    },
    outDir: 'dist-player',
    emptyOutDir: true,
    minify: true,
  },
});
