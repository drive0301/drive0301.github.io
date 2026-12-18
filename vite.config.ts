/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * GitHub Pages cannot send HTTP headers, so the production Content Security
 * Policy is delivered as a <meta> tag. It is only added to production builds
 * because the Vite dev server relies on inline scripts for hot reload.
 *
 * - No third-party origins are allowed for scripts, styles, fonts or fetch().
 * - WebRTC traffic is not covered by connect-src; ICE servers are controlled
 *   by the app's own settings (see src/config.ts).
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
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
