import { PROTOCOL } from '../config';
import { AppError } from '../lib/errors';
import { paddingChunks } from '../privacy/padme';

/**
 * Control messages sent as JSON text over the DataChannel. File bytes travel
 * separately as binary frames (see frames.ts).
 *
 * Every message received from the peer is validated against an exact schema:
 * unknown types, missing or extra fields, wrong types and out-of-range values
 * are protocol violations and close the connection.
 */

export type RejectReason = 'too-large' | 'no-space' | 'too-many' | 'busy' | 'bad-offer';

export type ControlMessage =
  // Peer authentication (see src/auth/authenticator.ts)
  | { t: 'auth-commit'; c: string }
  // q: ML-KEM-768 public key (auth-nonce) or ciphertext (auth-reveal)
  | { t: 'auth-nonce'; n: string; k: string; q: string }
  | { t: 'auth-reveal'; n: string; k: string; q: string }
  | { t: 'auth-confirm' }
  | { t: 'auth-reject' }
  // File transfer (see src/transfer/)
  | {
      t: 'file-offer';
      id: string;
      handle: number;
      name: string;
      size: number;
      mime: string;
      chunkSize: number;
      chunks: number;
      /** Filler chunks sent after the real ones (Padmé), so the size on the wire is only a coarse bucket. */
      pad: number;
    }
  | { t: 'file-accept'; id: string }
  | { t: 'file-reject'; id: string; reason: RejectReason }
  | { t: 'file-ack'; id: string; stored: number }
  | { t: 'file-end'; id: string; root: string }
  | { t: 'file-result'; id: string; ok: boolean }
  | { t: 'file-cancel'; id: string }
  // Privacy: ask the other side to also send a constant stream (see controller.ts)
  | { t: 'cover-mode'; on: boolean }
  // Orderly shutdown
  | { t: 'bye' };

export type ControlType = ControlMessage['t'];

const HEX32 = /^[0-9a-f]{64}$/; // 32 bytes
const ID = /^[0-9a-f]{32}$/; // 16 bytes
const P256_PUBLIC_KEY = /^04[0-9a-f]{128}$/; // uncompressed point, 65 bytes
const PQ_PUBLIC_KEY = /^[0-9a-f]{2368}$/; // ML-KEM-768 encapsulation key, 1184 bytes
const PQ_CIPHERTEXT = /^[0-9a-f]{2176}$/; // ML-KEM-768 ciphertext, 1088 bytes
const REJECT_REASONS: readonly RejectReason[] = ['too-large', 'no-space', 'too-many', 'busy', 'bad-offer'];

type FieldCheck = (value: unknown) => boolean;

const isId: FieldCheck = (v) => typeof v === 'string' && ID.test(v);
const isHex32: FieldCheck = (v) => typeof v === 'string' && HEX32.test(v);
const isPublicKey: FieldCheck = (v) => typeof v === 'string' && P256_PUBLIC_KEY.test(v);
const isPqPublicKey: FieldCheck = (v) => typeof v === 'string' && PQ_PUBLIC_KEY.test(v);
const isPqCipherText: FieldCheck = (v) => typeof v === 'string' && PQ_CIPHERTEXT.test(v);
const isCount: FieldCheck = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isU32: FieldCheck = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const isBool: FieldCheck = (v) => typeof v === 'boolean';
const isText =
  (max: number): FieldCheck =>
  (v) =>
    typeof v === 'string' && v.length <= max;

const SCHEMAS: Record<ControlType, Record<string, FieldCheck>> = {
  'auth-commit': { c: isHex32 },
  'auth-nonce': { n: isHex32, k: isPublicKey, q: isPqPublicKey },
  'auth-reveal': { n: isHex32, k: isPublicKey, q: isPqCipherText },
  'auth-confirm': {},
  'auth-reject': {},
  'file-offer': {
    id: isId,
    handle: isU32,
    name: isText(1024),
    size: isCount,
    mime: isText(1024),
    chunkSize: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1024 && v <= 1024 * 1024,
    chunks: isU32,
    pad: isU32,
  },
  'file-accept': { id: isId },
  'file-reject': { id: isId, reason: (v) => typeof v === 'string' && (REJECT_REASONS as string[]).includes(v) },
  'file-ack': { id: isId, stored: isU32 },
  'file-end': { id: isId, root: isHex32 },
  'file-result': { id: isId, ok: isBool },
  'file-cancel': { id: isId },
  'cover-mode': { on: isBool },
  bye: {},
};

function violation(reason: string): AppError {
  return new AppError('protocol-violation', 'The other device sent invalid data, so the connection was closed.', {
    cause: new Error(reason),
  });
}

export function parseControlMessage(text: string): ControlMessage {
  if (text.length > PROTOCOL.maxControlMessageChars) throw violation('Control message too large');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw violation('Control message is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw violation('Not an object');
  const record = value as Record<string, unknown>;
  const type = record.t;
  if (typeof type !== 'string' || !Object.hasOwn(SCHEMAS, type)) throw violation('Unknown message type');
  const schema = SCHEMAS[type as ControlType];

  const keys = Object.keys(record);
  if (keys.length !== Object.keys(schema).length + 1) throw violation(`Unexpected fields in ${type}`);
  for (const [field, check] of Object.entries(schema)) {
    if (!Object.hasOwn(record, field) || !check(record[field])) throw violation(`Invalid field ${field} in ${type}`);
  }

  if (type === 'file-offer') {
    const size = record.size as number;
    const chunkSize = record.chunkSize as number;
    if (record.chunks !== Math.ceil(size / chunkSize)) throw violation('Chunk count does not match file size');
    if (record.pad !== paddingChunks(record.chunks)) throw violation('Padding does not match the chunk count');
  }
  return record as ControlMessage;
}

export function serializeControlMessage(message: ControlMessage): string {
  return JSON.stringify(message);
}

/** Sliding one-second counter used to drop peers that flood control messages. */
export class MessageRateLimiter {
  private windowStart = 0;
  private count = 0;

  constructor(private readonly maxPerSecond: number = PROTOCOL.maxControlMessagesPerSecond) {}

  check(now = performance.now()): void {
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.count = 0;
    }
    if (++this.count > this.maxPerSecond) throw violation('Control message rate exceeded');
  }
}
