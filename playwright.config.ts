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
  webServer: {
    command: 'npm run build && npx vite preview --port 4174 --strictPort --host 127.0.0.1 --bypass-lock',
    url: 'http://127.0.0.1:4174/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
