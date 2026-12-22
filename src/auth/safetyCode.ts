import { AUTH } from '../config';
import { concatBytes, utf8 } from '../lib/bytes';
import { sha256 } from '../lib/hash';

/**
 * Safety code and session keys.
 *
 * WebRTC encrypts everything with DTLS, but DTLS alone only proves that you
 * are talking to *whoever produced the SDP you pasted*. If someone tampered
 * with the codes while they were being passed along, they could sit in the
 * middle with their own DTLS certificates.
 *
 * So, inside the DTLS channel, the two browsers also run a hybrid key
 * exchange: ephemeral ECDH (P-256) plus ML-KEM-768 (post-quantum, FIPS 203),
 * and swap random nonces with commit-then-reveal. Every value that defines the
 * connection goes into one transcript hash:
 *   session id ‖ both DTLS fingerprints ‖ both nonces ‖ both ECDH public keys
 *   ‖ the offerer's ML-KEM public key
 *
 * - The 8-digit safety code is taken from the transcript. People compare it by
 *   voice; a man in the middle would have two different transcripts, so the
 *   two screens would show different codes.
 * - The AES-256-GCM keys for the second encryption layer come from BOTH
 *   shared secrets (ECDH ‖ ML-KEM) through HKDF, salted with the transcript
 *   and the ML-KEM ciphertext. An attacker must break P-256 and ML-KEM.
 *   The ciphertext is left out of the safety code on purpose: the answerer
 *   picks it after seeing everything, so including it would let a cheater
 *   retry it until the codes collide. Binding it into the keys instead means
 *   a changed ciphertext only gives the two sides different keys, and the
 *   connection fails.
 *
 * The answerer commits to its nonce and public key before it sees the
 * offerer's, so an attacker cannot try many values until the codes collide.
 * This is the same idea as ZRTP and Bluetooth "numeric comparison" pairing.
 * Only standard primitives are used (ECDH P-256, ML-KEM-768, SHA-256, HKDF,
 * AES-GCM).
 */

const COMMIT_LABEL = 'p2p-drive/v3/commitment';
const TRANSCRIPT_LABEL = 'p2p-drive/v3/transcript';
const CODE_LABEL = 'p2p-drive/v3/safety-code';
const KEY_SALT_LABEL = 'p2p-drive/v3/key-salt';

/** Length-prefixed encoding so no two different field lists hash the same bytes. */
function encodeFields(fields: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  for (const field of fields) {
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, field.length);
    parts.push(length, field);
  }
  return concatBytes(...parts);
}

/** Commitment to the answerer's nonce and ECDH public key. */
export async function commitment(nonce: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(encodeFields([utf8(COMMIT_LABEL), nonce, publicKey]));
}

export interface TranscriptInput {
  session: string;
  offererFingerprints: readonly string[];
  answererFingerprints: readonly string[];
  offererNonce: Uint8Array;
  answererNonce: Uint8Array;
  offererPublicKey: Uint8Array;
  answererPublicKey: Uint8Array;
  /** The offerer's ML-KEM-768 public (encapsulation) key. */
  offererPqKey: Uint8Array;
}

export async function transcriptHash(input: TranscriptInput): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(
    encodeFields([
      utf8(TRANSCRIPT_LABEL),
      utf8(input.session),
      utf8(input.offererFingerprints.join(',')),
      utf8(input.answererFingerprints.join(',')),
      input.offererNonce,
      input.answererNonce,
      input.offererPublicKey,
      input.answererPublicKey,
      input.offererPqKey,
    ]),
  );
}

export async function deriveSafetyCode(transcript: Uint8Array): Promise<string> {
  const digest = await sha256(encodeFields([utf8(CODE_LABEL), transcript]));
  // 48 bits reduced to 8 decimal digits: the modulo bias is below 2^-20.
  let value = 0;
  for (let i = 0; i < 6; i++) value = value * 256 + digest[i]!;
  const digits = AUTH.safetyCodeDigits;
  return (value % 10 ** digits).toString().padStart(digits, '0');
}

export interface SessionKeys {
  /** Encrypts what this side sends. */
  send: CryptoKey;
  /** Decrypts what this side receives. */
  receive: CryptoKey;
}

/**
 * Two AES-256-GCM keys, one per direction, from the hybrid secret
 * ECDH ‖ ML-KEM. Separate keys per direction mean the two sides' message
 * counters can never produce the same (key, nonce) pair.
 */
export async function deriveSessionKeys(
  role: 'offerer' | 'answerer',
  ownPrivateKey: CryptoKey,
  peerPublicKey: CryptoKey,
  pqSharedSecret: Uint8Array,
  pqCipherText: Uint8Array,
  transcript: Uint8Array<ArrayBuffer>,
): Promise<SessionKeys> {
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peerPublicKey }, ownPrivateKey, 256));
  const hybrid = concatBytes(ecdh, pqSharedSecret);
  const master = await crypto.subtle.importKey('raw', hybrid, 'HKDF', false, ['deriveKey']);
  // The raw secrets now live only inside the non-extractable HKDF key.
  ecdh.fill(0);
  hybrid.fill(0);
  const salt = await sha256(encodeFields([utf8(KEY_SALT_LABEL), transcript, pqCipherText]));
  const derive = (info: string) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) },
      master,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  const offererToAnswerer = await derive('p2p-drive/v3/offerer-to-answerer');
  const answererToOfferer = await derive('p2p-drive/v3/answerer-to-offerer');
  return role === 'offerer'
    ? { send: offererToAnswerer, receive: answererToOfferer }
    : { send: answererToOfferer, receive: offererToAnswerer };
}

/** Fresh ephemeral ECDH key pair. The private key can never be exported. */
export async function generateEcdhKeyPair(): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey; publicRaw: Uint8Array<ArrayBuffer> }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicRaw };
}

/** Import and validate the peer's public key (Web Crypto rejects points that are not on the curve). */
export async function importPeerPublicKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
}

/** "12345678" → "1234 5678" for easier reading aloud. */
export function formatSafetyCode(code: string): string {
  return code.replace(/(\d{4})(?=\d)/g, '$1 ');
}
