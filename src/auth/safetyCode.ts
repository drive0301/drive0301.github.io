import { AUTH } from '../config';
import { concatBytes, utf8 } from '../lib/bytes';
import { sha256 } from '../lib/hash';

/**
 * Safety-code derivation (short authentication string).
 *
 * WebRTC encrypts everything with DTLS, but DTLS alone only proves that you
 * are talking to *whoever produced the SDP you pasted*. If someone tampered
 * with the codes while they were being copied between devices, they could
 * sit in the middle with their own DTLS certificates.
 *
 * To detect that, both browsers derive a short code from
 *   - the session id,
 *   - both sides' DTLS certificate fingerprints, and
 *   - two random nonces exchanged with a commit-then-reveal step,
 * and the two people compare the code through a separate channel (voice
 * call or in person). A man in the middle would hold two different DTLS
 * connections with different fingerprints, so the codes would differ.
 *
 * The commitment (the answerer commits to its nonce before seeing the
 * offerer's nonce) stops an attacker from trying many nonces until the two
 * codes happen to match. This is the same idea used by ZRTP and Bluetooth
 * "numeric comparison" pairing; only standard SHA-256 is used.
 */

const COMMIT_LABEL = 'p2p-drive/v1/nonce-commitment';
const CODE_LABEL = 'p2p-drive/v1/safety-code';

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

export async function nonceCommitment(nonce: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(encodeFields([utf8(COMMIT_LABEL), nonce]));
}

export interface SafetyCodeInput {
  session: string;
  offererFingerprints: readonly string[];
  answererFingerprints: readonly string[];
  offererNonce: Uint8Array;
  answererNonce: Uint8Array;
}

export async function deriveSafetyCode(input: SafetyCodeInput): Promise<string> {
  const digest = await sha256(
    encodeFields([
      utf8(CODE_LABEL),
      utf8(input.session),
      utf8(input.offererFingerprints.join(',')),
      utf8(input.answererFingerprints.join(',')),
      input.offererNonce,
      input.answererNonce,
    ]),
  );
  // 48 bits reduced to 8 decimal digits: the modulo bias is below 2^-20.
  let value = 0;
  for (let i = 0; i < 6; i++) value = value * 256 + digest[i]!;
  const digits = AUTH.safetyCodeDigits;
  return (value % 10 ** digits).toString().padStart(digits, '0');
}

/** "12345678" → "1234 5678" for easier reading aloud. */
export function formatSafetyCode(code: string): string {
  return code.replace(/(\d{4})(?=\d)/g, '$1 ');
}
