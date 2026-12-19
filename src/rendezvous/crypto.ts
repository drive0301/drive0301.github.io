import { RENDEZVOUS } from '../config';
import { fromBase64Url, toBase64Url, toHex, utf8 } from '../lib/bytes';

/**
 * Turns a short code into (1) a meeting-place id that the relays see and
 * (2) an AES-256-GCM key for the meeting messages, which the relays can't read.
 *
 * PBKDF2-SHA-256 with many iterations makes guessing the code from a stored
 * relay message slow; HKDF-SHA-256 then separates the id from the key so the
 * id reveals nothing about the key. Only standard Web Crypto primitives.
 */
export interface Meeting {
  /** 64 hex characters, published as a tag; reveals nothing without the code. */
  readonly topic: string;
  readonly key: CryptoKey;
}

const SALT = utf8('p2p-drive/v3/short-code');
const AAD_LABEL = 'p2p-drive/v3/meeting-message';
const PAD_TO = 2048;
const MAX_CONTENT_CHARS = 64 * 1024;

export async function deriveMeeting(code: string, iterations: number = RENDEZVOUS.pbkdf2Iterations): Promise<Meeting> {
  const password = await crypto.subtle.importKey('raw', utf8(code), 'PBKDF2', false, ['deriveBits']);
  const master = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: SALT, iterations }, password, 256);
  const hkdf = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const topicBits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8('p2p-drive/v3/topic') },
    hkdf,
    256,
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8('p2p-drive/v3/message-key') },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { topic: toHex(new Uint8Array(topicBits)), key };
}

export type MeetingRole = 'host' | 'guest';

export type MeetingMessage =
  | { from: 'guest'; t: 'join'; s: ''; n: string }
  | { from: 'host'; t: 'offer'; s: string; n: string }
  | { from: 'guest'; t: 'answer'; s: string; n: string };

/** Encrypts a meeting message. All messages are padded to the same size bucket. */
export async function sealMeeting(meeting: Meeting, message: MeetingMessage): Promise<string> {
  const json = utf8(JSON.stringify(message));
  const size = Math.ceil((4 + json.length) / PAD_TO) * PAD_TO;
  const plain = new Uint8Array(size);
  new DataView(plain.buffer).setUint32(0, json.length);
  plain.set(json, 4);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(meeting.topic) }, meeting.key, plain);
  const out = new Uint8Array(12 + cipher.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(cipher), 12);
  return toBase64Url(out);
}

/** Decrypts and strictly validates a meeting message. Returns null for anything that isn't ours. */
export async function openMeeting(meeting: Meeting, content: string): Promise<MeetingMessage | null> {
  if (typeof content !== 'string' || content.length > MAX_CONTENT_CHARS || !/^[A-Za-z0-9_-]+$/.test(content)) return null;
  try {
    const bytes = fromBase64Url(content);
    if (bytes.length < 12 + 16 + PAD_TO) return null;
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: aad(meeting.topic) }, meeting.key, bytes.subarray(12)),
    );
    const length = new DataView(plain.buffer).getUint32(0);
    if (4 + length > plain.length) return null;
    return parseMeetingMessage(new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(4, 4 + length)));
  } catch {
    return null;
  }
}

const SHAPES: Record<string, MeetingRole> = { join: 'guest', offer: 'host', answer: 'guest' };

export function parseMeetingMessage(text: string): MeetingMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(',');
  if (keys !== 'from,n,s,t') return null;
  if (typeof r.t !== 'string' || !Object.hasOwn(SHAPES, r.t) || r.from !== SHAPES[r.t]) return null;
  if (typeof r.n !== 'string' || !/^[0-9a-f]{32}$/.test(r.n)) return null;
  if (typeof r.s !== 'string' || r.s.length > 48 * 1024) return null;
  if ((r.t === 'join') !== (r.s === '')) return null;
  return r as MeetingMessage;
}

function aad(topic: string): Uint8Array<ArrayBuffer> {
  return utf8(`${AAD_LABEL}/${topic}`);
}
