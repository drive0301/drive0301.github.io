/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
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
function contentSecurityPolicy(rendezvousOrigin: string | null): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // The only other origin the page may contact is the optional short-code server.
    `connect-src 'self'${rendezvousOrigin ? ` ${rendezvousOrigin}` : ''}`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

function originOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function productionSecurityHeaders(policy: string): Plugin {
  return {
    name: 'p2p-drive:production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<!-- CSP -->',
        `<meta http-equiv="Content-Security-Policy" content="${policy}" />`,
      );
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const policy = contentSecurityPolicy(originOf(env.VITE_RENDEZVOUS_URL));
  return {
  // The GitHub Actions workflow passes --base /<repository-name>/.
  // A relative base keeps local previews and other static hosts working.
  base: './',
  plugins: [react(), productionSecurityHeaders(policy)],
  build: {
    target: 'es2022',
    sourcemap: false,
    modulePreload: { polyfill: false },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
  };
});
