import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths so the built site works from any folder on any static host
  base: './',
  build: {
    chunkSizeWarningLimit: 1000, // three.js is one large chunk; that's expected
  },
});
