import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: '../frontend/cloudflare.config.ts',
      miniflare: { bindings: { DEV_ATHLETE_ID: 'me' } },
    }),
  ],
});
