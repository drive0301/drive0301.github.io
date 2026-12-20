import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests drive a real production build in separate browser
 * processes (one browser instance per peer).
 *
 * - STUN is switched off in the tests (see e2e/p2p.spec.ts), so the two
 *   browsers connect over this machine's own network only.
 * - Short codes use a local test relay (e2e/test-relay.mjs) instead of the
 *   public meeting points. A second, unreachable relay address checks that
 *   one dead meeting point does not break anything.
 * - The test build goes to dist-e2e/, so it never mixes with the real build.
 */
export const TEST_RELAY_PORT = 4180;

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
      command: 'node e2e/test-relay.mjs',
      url: `http://127.0.0.1:${TEST_RELAY_PORT}/`,
      env: { RELAY_PORT: String(TEST_RELAY_PORT) },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npx tsc -b && npx vite build --outDir dist-e2e --emptyOutDir && node scripts/make-offline.mjs dist-e2e && npx vite preview --outDir dist-e2e --port 4174 --strictPort --host 127.0.0.1 --bypass-lock',
      url: 'http://127.0.0.1:4174/',
      // No built-in relay in the local tests: they connect on this machine only and use none of the monthly allowance.
      env: { VITE_RELAYS: `ws://127.0.0.1:${TEST_RELAY_PORT},ws://127.0.0.1:4189`, VITE_NO_TURN: '1' },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
