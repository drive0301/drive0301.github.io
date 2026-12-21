import { utf8 } from '../lib/bytes';
import { AppError } from '../lib/errors';

/**
 * Second encryption layer, inside DTLS.
 *
 * After both people confirm the safety code, every message in both
 * directions (control messages, file names and file chunks alike) is sealed
 * with AES-256-GCM using the per-direction keys from the authenticated ECDH
 * exchange (see safetyCode.ts). If the browser's DTLS were ever broken, file
 * contents and names would still be unreadable.
 *
 * Wire format of one DataChannel message: ciphertext ‖ 16-byte GCM tag.
 * Plaintext:  kind (1 byte) ‖ length (uint32) ‖ data ‖ zero padding
 *
 * - Nonce = 4 zero bytes ‖ 64-bit message counter. The DataChannel is ordered
 *   and reliable, so both sides count in step. A dropped, replayed, reordered
 *   or altered message fails authentication and closes the connection.
 * - Padding rounds every plaintext up to a multiple of 256 bytes, so someone
 *   watching the network can't read exact file-name lengths or exact sizes.
 */

/**
 * control: a JSON control message. frame: a file chunk frame.
 * cover: filler with no meaning, used to hide file sizes and transfer timing;
 * once encrypted and padded it cannot be told apart from a real chunk.
 * pad: a shared-pad message (see src/pad/).
 */
export const MESSAGE_KIND = { control: 0, frame: 1, cover: 2, pad: 3 } as const;
export type MessageKind = (typeof MESSAGE_KIND)[keyof typeof MESSAGE_KIND];

const KNOWN_KINDS: ReadonlySet<number> = new Set(Object.values(MESSAGE_KIND));
const HEADER_BYTES = 5;
const TAG_BYTES = 16;
const PAD_TO = 256;
const AAD = utf8('p2p-drive/v2/sealed-message');

/** Bytes a sealed message adds on top of its data, at most. */
export const SEAL_OVERHEAD_BYTES = HEADER_BYTES + TAG_BYTES + PAD_TO - 1;

export class SecureChannel {
  private sendCounter = 0n;
  private receiveCounter = 0n;
  private sendKey: CryptoKey | null;
  private receiveKey: CryptoKey | null;

  constructor(sendKey: CryptoKey, receiveKey: CryptoKey) {
    this.sendKey = sendKey;
    this.receiveKey = receiveKey;
  }

  /**
   * Encrypt one message. The counter is taken synchronously, so messages must
   * be *sent* in the order seal() was called (the caller queues them).
   */
  seal(kind: MessageKind, data: Uint8Array, padTo = 0): Promise<Uint8Array<ArrayBuffer>> {
    const key = this.sendKey;
    if (!key) return Promise.reject(closed());
    const iv = nonce(this.sendCounter++);
    const padded = sealedPlaintextLength(data.length, padTo);
    const plaintext = new Uint8Array(padded);
    plaintext[0] = kind;
    new DataView(plaintext.buffer).setUint32(1, data.length);
    plaintext.set(data, HEADER_BYTES);
    return crypto.subtle
      .encrypt({ name: 'AES-GCM', iv, additionalData: AAD, tagLength: 128 }, key, plaintext)
      .then((ciphertext) => new Uint8Array(ciphertext));
  }

  /**
   * Decrypt the next message. Must be called in arrival order (the counter is
   * taken synchronously). Throws a protocol violation if the message was
   * altered, replayed, dropped or reordered.
   */
  async open(message: ArrayBuffer): Promise<{ kind: MessageKind; data: Uint8Array<ArrayBuffer> }> {
    const key = this.receiveKey;
    if (!key) throw closed();
    const iv = nonce(this.receiveCounter++);
    let plaintext: Uint8Array<ArrayBuffer>;
    try {
      if (message.byteLength < TAG_BYTES + PAD_TO) throw new Error('Too short');
      plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: AAD, tagLength: 128 }, key, message));
    } catch (error) {
      throw tampered(error);
    }
    const kind = plaintext[0];
    const length = new DataView(plaintext.buffer).getUint32(1);
    if (kind === undefined || !KNOWN_KINDS.has(kind) || HEADER_BYTES + length > plaintext.length) {
      throw tampered(new Error('Bad sealed header'));
    }
    return { kind: kind as MessageKind, data: plaintext.subarray(HEADER_BYTES, HEADER_BYTES + length) };
  }

  /** Forget the keys. Further seal/open calls fail. */
  destroy(): void {
    this.sendKey = null;
    this.receiveKey = null;
  }
}

function nonce(counter: bigint): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, counter);
  return iv;
}

function tampered(cause: unknown): AppError {
  return new AppError('protocol-violation', 'A message failed its encryption check, so the connection was closed for safety.', { cause });
}

function closed(): AppError {
  return new AppError('disconnected', 'The connection was closed.');
}

/**
 * Plaintext length before encryption: header + data, rounded up to a multiple
 * of 256 bytes, and at least `padTo` bytes (also rounded up to 256).
 */
export function sealedPlaintextLength(dataLength: number, padTo = 0): number {
  const natural = Math.ceil((HEADER_BYTES + dataLength) / PAD_TO) * PAD_TO;
  return Math.max(natural, Math.ceil(padTo / PAD_TO) * PAD_TO);
}

/** Bytes on the wire for a sealed message whose plaintext (with header) is padded to `padTo`. */
export function sealedWireLength(dataLength: number, padTo = 0): number {
  return sealedPlaintextLength(dataLength, padTo) + TAG_BYTES;
}

/** Plaintext size of a sealed message that carries `dataLength` bytes of data with no wasted room. */
export function sealTargetFor(dataLength: number): number {
  return HEADER_BYTES + dataLength;
}
