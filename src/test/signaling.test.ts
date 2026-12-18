import { describe, expect, it } from 'vitest';
import { SIGNALING } from '../config';
import { toBase64Url, utf8 } from '../lib/bytes';
import { decodeSignal, encodeSignal, type SignalPayload } from '../signaling/codec';
import { extractFingerprints } from '../signaling/sdp';

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');

function sdp(setup: 'actpass' | 'active', extra = ''): string {
  return [
    'v=0',
    'o=- 123 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=candidate:1 1 udp 2113937151 abc.local 50000 typ host',
    'a=ice-ufrag:abcd',
    'a=ice-pwd:abcdefghijklmnopqrstuvwx',
    `a=fingerprint:sha-256 ${FP}`,
    `a=setup:${setup}`,
    'a=mid:0',
    'a=sctp-port:5000',
    extra,
  ]
    .filter(Boolean)
    .join('\r\n') + '\r\n';
}

const SESSION = 'a'.repeat(64);

function invite(overrides: Partial<SignalPayload> = {}): SignalPayload {
  return { v: 1, kind: 'invite', session: SESSION, created: Date.now(), sdp: sdp('actpass'), ...overrides };
}

async function rawCode(value: unknown): Promise<string> {
  const stream = new Blob([utf8(JSON.stringify(value))]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return SIGNALING.codePrefix + toBase64Url(new Uint8Array(await new Response(stream).arrayBuffer()));
}

describe('signaling codes', () => {
  it('round-trips an invite, tolerating whitespace from chat apps', async () => {
    const code = await encodeSignal(invite());
    const wrapped = code.replace(/(.{40})/g, '$1\n  ');
    const decoded = await decodeSignal(wrapped, { expectedKind: 'invite' });
    expect(decoded.session).toBe(SESSION);
    expect(decoded.sdp).toBe(sdp('actpass'));
  });

  it('rejects a code without the app prefix', async () => {
    await expect(decodeSignal('hello', { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('rejects garbage after the prefix', async () => {
    await expect(decodeSignal(`${SIGNALING.codePrefix}!!!!`, { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
    await expect(decodeSignal(`${SIGNALING.codePrefix}AAAA`, { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('rejects oversized input before decoding', async () => {
    await expect(decodeSignal(SIGNALING.codePrefix + 'A'.repeat(SIGNALING.maxCodeChars), { expectedKind: 'invite' })).rejects.toMatchObject({
      code: 'invalid-code',
    });
  });

  it('stops a decompression bomb at the size limit', async () => {
    const bomb = await rawCode({ pad: 'x'.repeat(5 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(SIGNALING.maxCodeChars);
    await expect(decodeSignal(bomb, { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('rejects extra or missing fields', async () => {
    await expect(decodeSignal(await rawCode({ ...invite(), extra: 1 }), { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
    const missing: Partial<SignalPayload> = invite();
    delete missing.sdp;
    await expect(decodeSignal(await rawCode(missing), { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('rejects a malformed session id', async () => {
    await expect(decodeSignal(await encodeSignal(invite({ session: 'xyz' })), { expectedKind: 'invite' })).rejects.toMatchObject({
      code: 'invalid-code',
    });
  });

  it('tells the person when they pasted the wrong kind of code', async () => {
    const code = await encodeSignal(invite());
    await expect(decodeSignal(code, { expectedKind: 'response' })).rejects.toMatchObject({ code: 'wrong-code-type' });
  });

  it('rejects a response for a different invite', async () => {
    const code = await encodeSignal({ ...invite(), kind: 'response', sdp: sdp('active') });
    await expect(decodeSignal(code, { expectedKind: 'response', expectedSession: 'b'.repeat(64) })).rejects.toMatchObject({
      code: 'session-mismatch',
    });
  });

  it('rejects expired and future-dated codes', async () => {
    const old = await encodeSignal(invite({ created: Date.now() - SIGNALING.inviteLifetimeMs - SIGNALING.clockSkewMs - 1000 }));
    await expect(decodeSignal(old, { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'expired-code' });
    const future = await encodeSignal(invite({ created: Date.now() + SIGNALING.clockSkewMs + 60_000 }));
    await expect(decodeSignal(future, { expectedKind: 'invite' })).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('rejects SDP with media other than one data channel', async () => {
    const withAudio = sdp('actpass', 'm=audio 9 UDP/TLS/RTP/SAVPF 111');
    await expect(decodeSignal(await encodeSignal(invite({ sdp: withAudio })), { expectedKind: 'invite' })).rejects.toMatchObject({
      code: 'invalid-code',
    });
  });

  it('rejects SDP without a DTLS fingerprint or with the wrong setup role', async () => {
    const noFp = sdp('actpass').replace(/a=fingerprint:[^\r]+\r\n/, '');
    await expect(decodeSignal(await encodeSignal(invite({ sdp: noFp })), { expectedKind: 'invite' })).rejects.toMatchObject({
      code: 'invalid-code',
    });
    await expect(decodeSignal(await encodeSignal(invite({ sdp: sdp('active') })), { expectedKind: 'invite' })).rejects.toMatchObject({
      code: 'invalid-code',
    });
  });

  it('rejects SDP containing control characters', async () => {
    const bad = sdp('actpass').replace('s=-', 's=-' + String.fromCharCode(0));
    await expect(decodeSignal(await encodeSignal(invite({ sdp: bad })), { expectedKind: 'invite' })).rejects.toMatchObject({
      code: 'invalid-code',
    });
  });
});

describe('fingerprint extraction', () => {
  it('normalises and sorts sha-256 fingerprints and ignores other algorithms', () => {
    const text = `a=fingerprint:SHA-256 ${FP.toLowerCase()}\r\na=fingerprint:sha-1 AA:BB\r\n`;
    expect(extractFingerprints(text)).toEqual([`sha-256 ${FP}`]);
  });
});
