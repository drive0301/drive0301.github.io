/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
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
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    modulePreload: { polyfill: false },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
