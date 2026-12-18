import { PROTOCOL_VERSION, SIGNALING } from '../config';
import { fromBase64Url, toBase64Url, utf8 } from '../lib/bytes';
import { AppError } from '../lib/errors';
import { assertDataChannelSdp } from './sdp';

/**
 * Manual signaling codes.
 *
 * GitHub Pages only serves static files, so there is no server to introduce
 * two browsers to each other. Instead the people copy two text codes between
 * them through any channel they already use (chat, e-mail, …):
 *
 *   1. Invite code   (sender → receiver): SDP offer + random session id
 *   2. Response code (receiver → sender): SDP answer + the same session id
 *
 * Wire format: "P2PD1." + base64url(deflate-raw(JSON)).
 * Codes contain network addresses (ICE candidates) but never file data.
 */

export type SignalKind = 'invite' | 'response';

export interface SignalPayload {
  v: typeof PROTOCOL_VERSION;
  kind: SignalKind;
  /** 256-bit random session identifier, lowercase hex. Binds the response to one invite. */
  session: string;
  /** Creation time (ms since epoch) used to expire stale invites. */
  created: number;
  /** Complete SDP including all gathered ICE candidates (non-trickle). */
  sdp: string;
}

const SESSION_ID_PATTERN = /^[0-9a-f]{64}$/;
const PAYLOAD_KEYS = ['created', 'kind', 'sdp', 'session', 'v'];

export async function encodeSignal(payload: SignalPayload): Promise<string> {
  const json = utf8(JSON.stringify(payload));
  const compressed = await runStream(json, new CompressionStream('deflate-raw'), Number.MAX_SAFE_INTEGER);
  return SIGNALING.codePrefix + toBase64Url(compressed);
}

export interface DecodeOptions {
  expectedKind: SignalKind;
  /** For a response: the session id of the invite we created. */
  expectedSession?: string;
  now?: number;
}

/**
 * Parse and validate a pasted code. Every check runs before any value from the
 * code reaches RTCPeerConnection. Errors carry user-safe messages only.
 */
export async function decodeSignal(raw: string, options: DecodeOptions): Promise<SignalPayload> {
  const invalid = (reason: string, cause?: unknown) =>
    new AppError('invalid-code', 'That code is not valid. Copy the whole code and try again.', {
      cause: cause ?? new Error(reason),
    });

  if (typeof raw !== 'string' || raw.length > SIGNALING.maxCodeChars * 2) throw invalid('Too long');
  // People often paste codes with line breaks or spaces from chat apps.
  const text = raw.replace(/\s+/g, '');
  if (text.length === 0) throw invalid('Empty');
  if (text.length > SIGNALING.maxCodeChars) throw invalid('Too long');
  if (!text.startsWith(SIGNALING.codePrefix)) throw invalid('Missing prefix');

  let json: string;
  try {
    const compressed = fromBase64Url(text.slice(SIGNALING.codePrefix.length));
    const bytes = await runStream(compressed, new DecompressionStream('deflate-raw'), SIGNALING.maxDecodedBytes);
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw invalid('Decoding failed', error);
  }

  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw invalid('JSON parse failed', error);
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('Not an object');
  const keys = Object.keys(value).sort();
  if (keys.length !== PAYLOAD_KEYS.length || keys.some((key, i) => key !== PAYLOAD_KEYS[i])) {
    throw invalid('Unexpected fields');
  }
  const record = value as Record<string, unknown>;
  if (record.v !== PROTOCOL_VERSION) {
    throw new AppError('invalid-code', 'This code was made by a different version of the app. Both people should reload the page.');
  }
  if (record.kind !== 'invite' && record.kind !== 'response') throw invalid('Bad kind');
  if (typeof record.session !== 'string' || !SESSION_ID_PATTERN.test(record.session)) throw invalid('Bad session');
  if (typeof record.created !== 'number' || !Number.isSafeInteger(record.created)) throw invalid('Bad timestamp');
  if (typeof record.sdp !== 'string') throw invalid('Bad SDP');

  const payload: SignalPayload = {
    v: PROTOCOL_VERSION,
    kind: record.kind,
    session: record.session,
    created: record.created,
    sdp: record.sdp,
  };

  if (payload.kind !== options.expectedKind) {
    throw new AppError(
      'wrong-code-type',
      payload.kind === 'invite'
        ? 'This is an invite code. Paste it on the other device under “Join”.'
        : 'This is a response code. Paste it on the device that created the invite.',
    );
  }

  if (options.expectedSession !== undefined && payload.session !== options.expectedSession) {
    throw new AppError(
      'session-mismatch',
      'This response belongs to a different invite. Ask the other person to answer your latest invite.',
    );
  }

  const now = options.now ?? Date.now();
  if (payload.created > now + SIGNALING.clockSkewMs) {
    throw invalid('Created in the future');
  }
  if (now - payload.created > SIGNALING.inviteLifetimeMs + SIGNALING.clockSkewMs) {
    throw new AppError('expired-code', 'This code has expired. Create a new invite.');
  }

  assertDataChannelSdp(payload.sdp, payload.kind === 'invite' ? 'offer' : 'answer');
  return payload;
}

/** Pipe bytes through a (de)compression stream, aborting once the output exceeds maxBytes. */
async function runStream(
  input: Uint8Array<ArrayBuffer>,
  transform: TransformStream<BufferSource, Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = transform.writable.getWriter();
  const writing = writer.write(input).then(() => writer.close());
  writing.catch(() => undefined);

  const reader = transform.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Decoded data exceeds limit');
    }
    chunks.push(value);
  }
  await writing;

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
