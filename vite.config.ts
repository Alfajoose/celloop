import { defineConfig } from 'vite';

// Relative asset paths so the build loads from file:// inside the desktop app.
export default defineConfig({
  base: './',
});
