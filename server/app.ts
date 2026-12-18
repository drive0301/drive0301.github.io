/**
 * P2P Drive rendezvous server.
 *
 * Its only job is to let two browsers swap their (encrypted) connection codes
 * using a short code a person can say out loud. It never sees files, never
 * sees the short code itself, and cannot read what it stores:
 *
 *   - The browser derives, from the short code, a room id and two AES-GCM
 *     keys (PBKDF2-SHA-256, 600 000 iterations, then HKDF). The server only
 *     receives the room id (a hash) and AES-GCM ciphertext.
 *   - Each room holds one invite and one response, can be claimed once, and
 *     expires after 15 minutes.
 *   - The owner and the claimer prove who they are with random tokens; the
 *     server stores only SHA-256 hashes of them.
 *   - Requests are rate-limited per client using a salted hash of the IP
 *     address that is kept for about a minute. Nothing is logged.
 *
 * Even a malicious server cannot connect two people to itself unnoticed:
 * the safety-code check in the app detects any man in the middle.
 */

export const ROOM_TTL_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_BLOB_CHARS = 48 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://khairullah-ibrahim-khail.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:4174',
];

/** Requests per client per minute, by action. */
const RATE_LIMITS = {
  create: 10,
  claim: 15,
  response: 10,
  poll: 90,
  delete: 20,
} as const;
type Action = keyof typeof RATE_LIMITS;

interface Room {
  invite: string;
  ownerHash: string;
  claimerHash: string | null;
  response: string | null;
  created: number;
}

export interface AppOptions {
  allowedOrigins?: readonly string[];
  now?: () => number;
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export function createHandler(kv: Deno.Kv, options: AppOptions = {}) {
  const allowed = new Set(options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS);
  const now = options.now ?? Date.now;

  return async function handle(request: Request, info: { remoteAddr: Deno.Addr }): Promise<Response> {
    const origin = request.headers.get('origin');
    const cors = origin !== null && allowed.has(origin) ? origin : null;

    try {
      const url = new URL(request.url);
      if (request.method === 'OPTIONS') {
        if (!cors) throw new HttpError(403, 'origin-not-allowed');
        return reply(204, null, cors, {
          'access-control-allow-methods': 'GET, POST, PUT',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
        });
      }
      if (url.pathname === '/v1/health' && request.method === 'GET') {
        return reply(200, { ok: true }, cors);
      }
      // Only the app's own pages may use the API from a browser.
      if (!cors) throw new HttpError(403, 'origin-not-allowed');

      const match = /^\/v1\/rooms(?:\/([0-9a-f]{64})(?:\/(claim|response|poll|delete))?)?$/.exec(url.pathname);
      if (!match) throw new HttpError(404, 'not-found');
      const [, id, action] = match;
      const client = clientAddress(info.remoteAddr);

      if (!id && request.method === 'POST') {
        await limit(kv, 'create', client, now());
        return reply(201, await createRoom(kv, await readJson(request), now()), cors);
      }
      if (id && action === 'claim' && request.method === 'POST') {
        await limit(kv, 'claim', client, now());
        return reply(200, await claimRoom(kv, id, await readJson(request), now()), cors);
      }
      if (id && action === 'response' && request.method === 'PUT') {
        await limit(kv, 'response', client, now());
        await putResponse(kv, id, await readJson(request), now());
        return reply(204, null, cors);
      }
      if (id && action === 'poll' && request.method === 'POST') {
        await limit(kv, 'poll', client, now());
        const result = await pollRoom(kv, id, await readJson(request), now());
        return reply(200, result, cors);
      }
      if (id && action === 'delete' && request.method === 'POST') {
        await limit(kv, 'delete', client, now());
        await deleteRoom(kv, id, await readJson(request));
        return reply(204, null, cors);
      }
      throw new HttpError(405, 'method-not-allowed');
    } catch (error) {
      if (error instanceof HttpError) return reply(error.status, { error: error.code }, cors);
      // Never echo internal details.
      return reply(500, { error: 'server-error' }, cors);
    }
  };
}

// ───────────────────────── room operations ─────────────────────────

async function createRoom(kv: Deno.Kv, body: Record<string, unknown>, now: number) {
  const id = field(body, 'id', HEX64);
  const invite = blob(body, 'invite');
  const ownerHash = field(body, 'owner', HEX64);
  exactKeys(body, ['id', 'invite', 'owner']);

  const room: Room = { invite, ownerHash, claimerHash: null, response: null, created: now };
  const result = await kv
    .atomic()
    .check({ key: ['room', id], versionstamp: null })
    .set(['room', id], room, { expireIn: ROOM_TTL_MS })
    .commit();
  if (!result.ok) throw new HttpError(409, 'room-exists');
  return { expiresAt: now + ROOM_TTL_MS };
}

async function claimRoom(kv: Deno.Kv, id: string, body: Record<string, unknown>, now: number) {
  const claimerHash = field(body, 'claimer', HEX64);
  exactKeys(body, ['claimer']);
  const entry = await getLiveRoom(kv, id, now);
  if (entry.value.claimerHash !== null) throw new HttpError(409, 'already-claimed');
  const updated: Room = { ...entry.value, claimerHash };
  const result = await kv
    .atomic()
    .check(entry)
    .set(['room', id], updated, { expireIn: remaining(updated, now) })
    .commit();
  // Someone else claimed it in the same instant: only one claimer can win.
  if (!result.ok) throw new HttpError(409, 'already-claimed');
  return { invite: entry.value.invite };
}

async function putResponse(kv: Deno.Kv, id: string, body: Record<string, unknown>, now: number) {
  const token = field(body, 'token', TOKEN);
  const response = blob(body, 'response');
  exactKeys(body, ['token', 'response']);
  const entry = await getLiveRoom(kv, id, now);
  if (entry.value.claimerHash === null || !(await tokenMatches(token, entry.value.claimerHash))) {
    throw new HttpError(403, 'not-claimer');
  }
  if (entry.value.response !== null) throw new HttpError(409, 'response-exists');
  const updated: Room = { ...entry.value, response };
  const result = await kv
    .atomic()
    .check(entry)
    .set(['room', id], updated, { expireIn: remaining(updated, now) })
    .commit();
  if (!result.ok) throw new HttpError(409, 'conflict');
}

async function pollRoom(kv: Deno.Kv, id: string, body: Record<string, unknown>, now: number) {
  const token = field(body, 'token', TOKEN);
  exactKeys(body, ['token']);
  const entry = await getLiveRoom(kv, id, now);
  if (!(await tokenMatches(token, entry.value.ownerHash))) throw new HttpError(403, 'not-owner');
  if (entry.value.response === null) {
    return { status: entry.value.claimerHash === null ? 'waiting' : 'claimed' };
  }
  // Delivered: the room has done its job and is deleted at once.
  await kv.atomic().check(entry).delete(['room', id]).commit();
  return { status: 'answered', response: entry.value.response };
}

async function deleteRoom(kv: Deno.Kv, id: string, body: Record<string, unknown>) {
  const token = field(body, 'token', TOKEN);
  exactKeys(body, ['token']);
  const entry = await kv.get<Room>(['room', id]);
  if (entry.value === null) return;
  if (!(await tokenMatches(token, entry.value.ownerHash))) throw new HttpError(403, 'not-owner');
  await kv.atomic().check(entry).delete(['room', id]).commit();
}

async function getLiveRoom(kv: Deno.Kv, id: string, now: number) {
  const entry = await kv.get<Room>(['room', id]);
  // KV expiry is lazy, so also check the age here.
  if (entry.value === null || now - entry.value.created > ROOM_TTL_MS) throw new HttpError(404, 'no-room');
  return entry as Deno.KvEntry<Room>;
}

function remaining(room: Room, now: number): number {
  return Math.max(1000, ROOM_TTL_MS - (now - room.created));
}

// ───────────────────────── rate limiting ─────────────────────────

/**
 * Fixed one-minute windows keyed by a salted SHA-256 of the client address.
 * The salt is random, rotates daily and lives only in KV, so stored keys
 * cannot be turned back into IP addresses with a lookup table.
 */
async function limit(kv: Deno.Kv, action: Action, client: string, now: number): Promise<void> {
  const minute = Math.floor(now / 60_000);
  const salt = await dailySalt(kv, now);
  const who = await sha256Hex(`${salt}:${client}`);
  const key = ['rate', action, who, minute];
  // Compare-and-set so concurrent requests cannot undercount; entries expire on their own.
  for (let attempt = 0; attempt < 5; attempt++) {
    const entry = await kv.get<number>(key);
    const count = (entry.value ?? 0) + 1;
    if (count > RATE_LIMITS[action]) throw new HttpError(429, 'rate-limited');
    const result = await kv.atomic().check(entry).set(key, count, { expireIn: 120_000 }).commit();
    if (result.ok) return;
  }
  throw new HttpError(429, 'rate-limited');
}

async function dailySalt(kv: Deno.Kv, now: number): Promise<string> {
  const day = Math.floor(now / 86_400_000);
  const key = ['salt', day];
  const existing = await kv.get<string>(key);
  if (existing.value) return existing.value;
  const fresh = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await kv.atomic().check({ key, versionstamp: null }).set(key, fresh, { expireIn: 2 * 86_400_000 }).commit();
  return (await kv.get<string>(key)).value ?? fresh;
}

function clientAddress(addr: Deno.Addr): string {
  return addr.transport === 'tcp' || addr.transport === 'udp' ? addr.hostname : 'local';
}

// ───────────────────────── input handling ─────────────────────────

async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'json-required');
  }
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, 'too-large');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'empty-body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError(413, 'too-large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(400, 'bad-json');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'bad-json');
  return value as Record<string, unknown>;
}

function field(body: Record<string, unknown>, name: string, pattern: RegExp): string {
  const value = body[name];
  if (typeof value !== 'string' || !pattern.test(value)) throw new HttpError(400, `bad-${name}`);
  return value;
}

function blob(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== 'string' || value.length < 40 || value.length > MAX_BLOB_CHARS || !B64URL.test(value)) {
    throw new HttpError(400, `bad-${name}`);
  }
  return value;
}

function exactKeys(body: Record<string, unknown>, keys: string[]): void {
  const actual = Object.keys(body).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
    throw new HttpError(400, 'unexpected-fields');
  }
}

// ───────────────────────── crypto helpers ─────────────────────────

async function tokenMatches(token: string, expectedHash: string): Promise<boolean> {
  const actual = await sha256Hex(token);
  // Constant-time comparison of two equal-length hex strings.
  let diff = actual.length ^ expectedHash.length;
  for (let i = 0; i < actual.length && i < expectedHash.length; i++) {
    diff |= actual.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ───────────────────────── responses ─────────────────────────

function reply(status: number, body: unknown, origin: string | null, extra: Record<string, string> = {}): Response {
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'strict-transport-security': 'max-age=63072000',
    ...extra,
  });
  if (origin) {
    headers.set('access-control-allow-origin', origin);
    headers.set('vary', 'Origin');
  }
  if (body === null) return new Response(null, { status, headers });
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}
