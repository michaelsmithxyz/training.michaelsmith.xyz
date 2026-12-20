import { cloudflare } from '@cloudflare/vite-plugin';
import stylex from '@stylexjs/unplugin/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // The StyleX plugin's type declarations return `any`, though it builds a standard Vite plugin.
  // oxlint-disable-next-line typescript/no-unsafe-assignment
  plugins: [stylex(), cloudflare()],
  oxc: { jsx: { runtime: 'automatic' } },
});
