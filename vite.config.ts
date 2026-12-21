/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';

/**
 * Public Nostr relays used as meeting points for short codes (approved by the
 * owner on 2026-12-20). Tested on 2026-12-20: each accepted and forwarded an
 * ephemeral event within ~0.4 s. VITE_RELAYS (comma-separated) overrides the
 * list, e.g. for the end-to-end tests, which use a local test relay.
 */
const DEFAULT_RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://nostr.mom',
  'wss://relay.snort.social',
  'wss://offchain.pub',
  'wss://relay.nostr.net',
  'wss://nostr.oxtr.dev',
  'wss://nostr.data.haus',
  'wss://nostr.bitcoiner.social',
  'wss://relay.damus.io',
];

const RELAYS = (process.env.VITE_RELAYS ?? '')
  .split(',')
  .map((url) => url.trim())
  .filter((url) => /^wss?:\/\/[A-Za-z0-9.\-:]+(\/[A-Za-z0-9._\-/]*)?$/.test(url));
const relays = RELAYS.length > 0 ? RELAYS : DEFAULT_RELAYS;

/**
 * Built-in TURN relay (ExpressTURN free plan, approved by the owner on
 * 2026-12-20). turn-service.json holds the relay's TURN-only username and
 * password; an empty list switches the feature off. They are public by
 * design (see src/webrtc/turnService.ts). VITE_NO_TURN=1 leaves them out,
 * e.g. for the local end-to-end tests.
 */
const TURN_URL = /^turns?:[A-Za-z0-9.-]{1,253}(:\d{1,5})?(\?transport=(udp|tcp))?$/;

/** Same rules as src/webrtc/turnList.ts (kept separate so the test runner doesn't load app files through this config). */
function parseTurnServers(list: unknown[]): { urls: string; username: string; credential: string }[] {
  return list.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { urls, username, credential } = entry as Record<string, unknown>;
    if (typeof urls !== 'string' || !TURN_URL.test(urls)) return [];
    if (typeof username !== 'string' || username.length === 0 || username.length > 256) return [];
    if (typeof credential !== 'string' || credential.length === 0 || credential.length > 256) return [];
    return [{ urls, username, credential }];
  });
}

function readTurnService(): { iceServers: { urls: string; username: string; credential: string }[] } | null {
  const raw = JSON.parse(readFileSync(new URL('./turn-service.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const list = Array.isArray(raw.iceServers) ? raw.iceServers : [];
  const iceServers = parseTurnServers(list);
  if (iceServers.length !== list.length) throw new Error('turn-service.json: every entry needs a turn:/turns: url, a username and a credential');
  return iceServers.length > 0 ? { iceServers } : null;
}
const turnService = process.env.VITE_NO_TURN === '1' ? null : readTurnService();

/**
 * GitHub Pages cannot send HTTP headers, so the production Content Security
 * Policy is delivered as a <meta> tag. It is only added to production builds
 * because the Vite dev server relies on inline scripts for hot reload.
 *
 * - No third-party origins are allowed for scripts, styles, fonts or fetch().
 * - connect-src allows only this site and the meeting-point relays.
 * - WebRTC traffic is not covered by connect-src; ICE servers are controlled
 *   by the app's own settings (see src/config.ts).
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${relays.join(' ')}`,
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

function productionSecurityHeaders(): Plugin {
  return {
    name: 'p2p-drive:production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<!-- CSP -->',
        `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />`,
      );
    },
  };
}

export default defineConfig({
  // The GitHub Actions workflow passes --base /<repository-name>/.
  // A relative base keeps local previews and other static hosts working.
  base: './',
  plugins: [react(), productionSecurityHeaders()],
  define: {
    __RELAYS__: JSON.stringify(relays),
    __TURN_SERVICE__: JSON.stringify(turnService),
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    modulePreload: { polyfill: false },
    // The lazily loaded editor (CodeMirror, all languages) is about 1 MB before
    // compression; the one-file offline build is about 1.5 MB.
    chunkSizeWarningLimit: 1600,
    // The website loads the shared-pad editor only when it is opened. The
    // offline version (scripts/make-offline.mjs) needs everything in one file.
    ...(process.env.OFFLINE_SINGLE_FILE === '1' ? { rolldownOptions: { output: { codeSplitting: false } } } : {}),
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
