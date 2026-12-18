import { RENDEZVOUS } from '../config';
import { toBase64Url, toHex, utf8 } from '../lib/bytes';
import { AppError } from '../lib/errors';
import { sha256 } from '../lib/hash';
import { randomBytes } from '../lib/random';

/**
 * Client for the optional rendezvous server (server/ in this repository).
 * Everything sent is either a hash or AES-GCM ciphertext; see shortCode.ts.
 */

/** A final (4xx) answer from the server; `serverCode` is its machine-readable reason. */
export class RendezvousError extends AppError {
  constructor(
    readonly serverCode: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super('invalid-code', message, options);
    this.name = 'RendezvousError';
  }
}

export type PollResult = { status: 'waiting' } | { status: 'claimed' } | { status: 'answered'; response: string };

export function rendezvousAvailable(): boolean {
  return RENDEZVOUS.url !== null;
}

/** A random bearer token and the SHA-256 hash the server stores instead of it. */
export async function newToken(): Promise<{ token: string; hash: string }> {
  const token = toBase64Url(randomBytes(32));
  return { token, hash: toHex(await sha256(utf8(token))) };
}

export async function createRoom(roomId: string, invite: string, ownerHash: string): Promise<void> {
  await request('POST', '/v1/rooms', { id: roomId, invite, owner: ownerHash });
}

export async function claimRoom(roomId: string, claimerHash: string): Promise<string> {
  const body = await request('POST', `/v1/rooms/${roomId}/claim`, { claimer: claimerHash });
  if (typeof body?.invite !== 'string') throw unexpected();
  return body.invite;
}

export async function putResponse(roomId: string, claimToken: string, response: string): Promise<void> {
  await request('PUT', `/v1/rooms/${roomId}/response`, { token: claimToken, response });
}

export async function pollRoom(roomId: string, ownerToken: string): Promise<PollResult> {
  const body = await request('POST', `/v1/rooms/${roomId}/poll`, { token: ownerToken });
  if (body?.status === 'waiting' || body?.status === 'claimed') return { status: body.status };
  if (body?.status === 'answered' && typeof body.response === 'string') return { status: 'answered', response: body.response };
  throw unexpected();
}

export async function deleteRoom(roomId: string, ownerToken: string): Promise<void> {
  await request('POST', `/v1/rooms/${roomId}/delete`, { token: ownerToken }, 1);
}

const MESSAGES: Record<string, string> = {
  'no-room': 'No invite was found for this code. Check the code, or ask for a new one (codes expire after 15 minutes).',
  'already-claimed': 'This code has already been used. Ask the other person for a new code.',
  'rate-limited': 'Too many attempts. Wait a minute and try again.',
  'room-exists': 'Please try again.',
};

/**
 * JSON request with a timeout. Network errors and server errors (5xx) are
 * retried with backoff; client errors (4xx) are final and mapped to a clear message.
 */
async function request(method: string, path: string, body: unknown, attempts = 3): Promise<Record<string, unknown> | null> {
  const base = RENDEZVOUS.url;
  if (!base) throw new AppError('internal', 'Short codes are not available in this version of the app.');
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 600 * 2 ** (attempt - 1)));
    let response: Response;
    try {
      response = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        // No cookies or referrer go to the server.
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: AbortSignal.timeout(RENDEZVOUS.requestTimeoutMs),
      });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (response.status >= 500) {
      lastError = new Error(`Server error ${response.status}`);
      continue;
    }
    const text = await response.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        throw unexpected();
      }
    }
    const record = typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
    if (response.ok) return record;
    const code = typeof record?.error === 'string' ? record.error : '';
    throw new RendezvousError(code, MESSAGES[code] ?? 'The short-code service refused the request. Use the long code instead.', {
      cause: new Error(`HTTP ${response.status} ${code}`),
    });
  }
  throw new AppError('connection-failed', 'The short-code service could not be reached. Use the long code instead.', { cause: lastError });
}

function unexpected(): AppError {
  return new AppError('internal', 'The short-code service sent an unexpected reply. Use the long code instead.');
}
