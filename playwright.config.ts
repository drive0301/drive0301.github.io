import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests drive the real production build in separate browser
 * processes (one browser instance per peer), with no STUN/TURN server, exactly
 * as two people on the same network would use it.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4174/' },
  webServer: [
    {
      // Long-code-only build (no rendezvous server configured).
      command: 'npm run build && npx vite preview --port 4174 --strictPort --host 127.0.0.1 --bypass-lock',
      url: 'http://127.0.0.1:4174/',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // The real rendezvous server with a throwaway in-memory database.
      command: `${process.env.DENO_BIN ?? 'deno'} run --config server/deno.json --allow-net --allow-env server/main.ts`,
      url: 'http://127.0.0.1:8787/v1/health',
      env: { PORT: '8787', KV_PATH: ':memory:', ALLOWED_ORIGINS: 'http://127.0.0.1:4175' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // A build that uses that server for short codes.
      command:
        'npx vite build --outDir dist-e2e-short && npx vite preview --outDir dist-e2e-short --port 4175 --strictPort --host 127.0.0.1 --bypass-lock',
      env: { VITE_RENDEZVOUS_URL: 'http://127.0.0.1:8787' },
      url: 'http://127.0.0.1:4175/',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
