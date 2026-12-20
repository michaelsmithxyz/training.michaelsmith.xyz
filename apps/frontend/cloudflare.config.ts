import { bindings, defineConfig, exports } from 'cf/config';

import * as entrypoint from '../api/src/index.ts' with { type: 'cf-worker' };

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'training-api',
    compatibilityDate: '2026-12-17',
    entrypoint,
    workersDev: false,
    previewUrls: false,
    // Serves this package's Vite build from the same origin as the API, so one Access application covers both. Only
    // /api/* and /mcp run the Worker; any other path that isn't a file gets index.html.
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/mcp'],
    },
    domains: ['training.michaelsmith.xyz'],
    env: {
      // Cloudflare Access settings: the team domain, the Access application's AUD tag, and a JSON object mapping each
      // allowed email to its athlete id.
      ACCESS_TEAM_DOMAIN: bindings.text<string>('https://michaelsmithxyz.cloudflareaccess.com'),
      ACCESS_AUD: bindings.text<string>('29dad6ad9a40ffa30cbbf5c3f506b8c640092914ebe92fe4a8f8e31f76530eae'),
      ACCESS_ATHLETES: bindings.text<string>('{"smithr.michael1997@gmail.com": "me"}'),
      // Set only under `cf dev` (and by the tests), so requests to a loopback hostname skip Access locally and deployed
      // Workers never do.
      DEV_ATHLETE_ID: bindings.text<string>(mode === 'development' ? 'me' : ''),
    },
    exports: {
      TrainingLog: exports.durableObject({
        storage: 'sqlite',
      }),
    },
  },
}));
