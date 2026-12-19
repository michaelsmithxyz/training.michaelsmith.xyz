import stylex from '@stylexjs/unplugin/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // The StyleX plugin's type declarations return `any`, though it builds a standard Vite plugin.
  // oxlint-disable-next-line typescript/no-unsafe-assignment
  plugins: [stylex()],
  oxc: { jsx: { runtime: 'automatic' } },
  // The app calls the API under /api at its own origin. In development, forward those requests to
  // `wrangler dev` (`pnpm --filter @michaelsmithxyz/training-api dev`); the Host header stays localhost, so
  // the Worker's local Access bypass applies.
  server: { proxy: { '/api/': 'http://localhost:8787' } },
});
