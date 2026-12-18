import { toHex } from './bytes';

/**
 * All randomness in the app comes from the Web Crypto CSPRNG.
 * Math.random() must never be used for identifiers, nonces or secrets.
 */
export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

/** Random identifier as lowercase hex. 16 bytes = 128 bits unless stated otherwise. */
export function randomId(bytes = 16): string {
  return toHex(randomBytes(bytes));
}
