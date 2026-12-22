import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

/**
 * Post-quantum half of the hybrid key exchange: ML-KEM-768 (NIST FIPS 203).
 *
 * Why: someone who records the encrypted traffic today could, in the future,
 * break P-256 with a large quantum computer ("record now, decrypt later").
 * The session keys are derived from the P-256 secret AND the ML-KEM secret
 * together, so they stay safe as long as either one is unbroken.
 *
 * Web Crypto has no ML-KEM in today's browsers, so this uses @noble/post-quantum
 * (pinned version, tested against NIST ACVP vectors). It is not independently
 * audited yet; that is acceptable here only because it is used in hybrid mode:
 * even a broken ML-KEM cannot make the keys weaker than P-256 alone.
 *
 * Cost: well under a few milliseconds, once per connection. File transfer
 * speed is unaffected (files are still encrypted with AES-256-GCM).
 */

export const PQ_PUBLIC_KEY_BYTES = 1184;
export const PQ_CIPHERTEXT_BYTES = 1088;

export interface PqKeyPair {
  publicKey: Uint8Array<ArrayBuffer>;
  secretKey: Uint8Array;
}

/** Fresh ephemeral ML-KEM-768 key pair (random from crypto.getRandomValues). */
export function generatePqKeyPair(): PqKeyPair {
  const { publicKey, secretKey } = ml_kem768.keygen();
  return { publicKey: new Uint8Array(publicKey), secretKey };
}

/**
 * Encapsulate a fresh shared secret to the peer's public key.
 * Throws if the key is malformed (FIPS 203 input check).
 */
export function pqEncapsulate(peerPublicKey: Uint8Array): { cipherText: Uint8Array<ArrayBuffer>; sharedSecret: Uint8Array } {
  if (peerPublicKey.length !== PQ_PUBLIC_KEY_BYTES) throw new Error('Wrong ML-KEM public key length');
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(peerPublicKey);
  return { cipherText: new Uint8Array(cipherText), sharedSecret };
}

/**
 * Recover the shared secret. A tampered ciphertext does not throw: ML-KEM
 * returns an unrelated secret ("implicit rejection"), so the two sides end up
 * with different keys and the first encrypted message fails to open.
 */
export function pqDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array {
  if (cipherText.length !== PQ_CIPHERTEXT_BYTES) throw new Error('Wrong ML-KEM ciphertext length');
  return ml_kem768.decapsulate(cipherText, secretKey);
}
