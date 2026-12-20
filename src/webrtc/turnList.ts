// No imports: this file is also used by vite.config.ts at build time.

const ICE_URL = /^turns?:[A-Za-z0-9.-]{1,253}(:\d{1,5})?(\?transport=(udp|tcp))?$/;

/** Strictly checks a list of TURN servers; anything unexpected is dropped. Used at build time and in tests. */
export function parseTurnServers(body: unknown): { urls: string; username: string; credential: string }[] {
  if (!Array.isArray(body) || body.length > 12) return [];
  const out: { urls: string; username: string; credential: string }[] = [];
  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { urls, username, credential } = entry as Record<string, unknown>;
    if (typeof urls !== 'string' || !ICE_URL.test(urls)) continue;
    if (typeof username !== 'string' || typeof credential !== 'string') continue;
    if (username.length === 0 || username.length > 256 || credential.length === 0 || credential.length > 256) continue;
    out.push({ urls, username, credential });
  }
  return out;
}
