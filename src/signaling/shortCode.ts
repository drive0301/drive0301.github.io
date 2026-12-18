import { concatBytes, fromBase64Url, toBase64Url, toHex, utf8 } from '../lib/bytes';
import { AppError } from '../lib/errors';
import { randomBytes } from '../lib/random';

/**
 * Short codes: 8 characters a person can read out loud, e.g. "K7M2-9QXA".
 *
 * Alphabet: Crockford base32 (digits and letters without I, L, O, U), so
 * nothing is ambiguous when spoken or handwritten. When typed, O is read as 0
 * and I/L as 1. 8 symbols × 5 bits = 40 bits of randomness.
 *
 * From the short code the browser derives (PBKDF2-SHA-256, 600 000
 * iterations, then HKDF-SHA-256):
 *   - roomId      what the rendezvous server sees instead of the code
 *   - inviteKey   AES-256-GCM key for the invite
 *   - responseKey AES-256-GCM key for the response
 *
 * The server therefore stores only ciphertext under a hash. Recovering a code
 * from a room id means running 600 000 SHA-256 iterations per guess over a
 * space of 2^40 codes. Even if it succeeded, the safety-code check would still
 * reveal any attempt to sit in the middle of the connection.
 */

export const SHORT_CODE_LENGTH = 8;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_SALT = utf8('p2p-drive/v1/rendezvous');

export function generateShortCode(): string {
  // 32 symbols: the low five bits of a random byte are uniformly distributed.
  return Array.from(randomBytes(SHORT_CODE_LENGTH), (byte) => ALPHABET[byte & 31]!).join('');
}

/** Returns the canonical 8-character code, or null if the input is not a short code. */
export function normalizeShortCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== SHORT_CODE_LENGTH) return null;
  for (const char of cleaned) if (!ALPHABET.includes(char)) return null;
  return cleaned;
}

/** "K7M29QXA" → "K7M2-9QXA" */
export function formatShortCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export interface RoomKeys {
  roomId: string;
  inviteKey: CryptoKey;
  responseKey: CryptoKey;
}

export async function deriveRoomKeys(code: string): Promise<RoomKeys> {
  const password = await crypto.subtle.importKey('raw', utf8(`p2p-drive/v1:${code}`), 'PBKDF2', false, ['deriveBits']);
  const stretched = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: PBKDF2_SALT, iterations: PBKDF2_ITERATIONS },
    password,
    256,
  );
  const master = await crypto.subtle.importKey('raw', stretched, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const hkdf = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: utf8(info) });

  const roomId = toHex(new Uint8Array(await crypto.subtle.deriveBits(hkdf('p2p-drive/v1/room-id'), master, 256)));
  const aes = { name: 'AES-GCM', length: 256 };
  const inviteKey = await crypto.subtle.deriveKey(hkdf('p2p-drive/v1/invite-key'), master, aes, false, ['encrypt', 'decrypt']);
  const responseKey = await crypto.subtle.deriveKey(hkdf('p2p-drive/v1/response-key'), master, aes, false, ['encrypt', 'decrypt']);
  return { roomId, inviteKey, responseKey };
}

/** AES-256-GCM with a random 96-bit IV; the room id and direction are bound as associated data. */
export async function sealText(key: CryptoKey, roomId: string, purpose: 'invite' | 'response', text: string): Promise<string> {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8(`p2p-drive/v1/${purpose}/${roomId}`) },
    key,
    utf8(text),
  );
  return toBase64Url(concatBytes(iv, new Uint8Array(ciphertext)));
}

export async function openText(key: CryptoKey, roomId: string, purpose: 'invite' | 'response', sealed: string): Promise<string> {
  try {
    const bytes = fromBase64Url(sealed);
    if (bytes.length < 12 + 16) throw new Error('Too short');
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: utf8(`p2p-drive/v1/${purpose}/${roomId}`) },
      key,
      bytes.subarray(12),
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  } catch (error) {
    // Authentication failed: the data was altered or does not belong to this code.
    throw new AppError('invalid-code', 'The connection data for this code was damaged or altered. Ask for a new code.', { cause: error });
  }
}
