import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

// Relative base so the build works at a domain root or under any sub-path.
export default defineConfig({
  base: './',
  plugins: [preact()],
  build: { target: 'es2022' },
});
