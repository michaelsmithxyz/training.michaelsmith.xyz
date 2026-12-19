import stylex from '@stylexjs/unplugin/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // The StyleX plugin's type declarations return `any`, though it builds a standard Vite plugin.
  // oxlint-disable-next-line typescript/no-unsafe-assignment
  plugins: [stylex()],
  oxc: { jsx: { runtime: 'automatic' } },
  // The app calls the API at its own origin. In development, forward the API's paths to `wrangler dev`
  // (`pnpm --filter @michaelsmithxyz/training-api dev`); the Host header stays localhost, so the Worker's
  // local Access bypass applies.
  server: { proxy: { '^/(snapshot|actions|health)(/|\\?|$)': 'http://localhost:8787' } },
});
