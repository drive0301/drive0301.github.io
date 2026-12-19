import { schnorr } from '@noble/curves/secp256k1.js';
import { describe, expect, it, vi } from 'vitest';
import { fromHex, toHex, utf8 } from '../lib/bytes';
import { CODE_ALPHABET, CODE_LENGTH, formatShortCode, generateShortCode, normalizeShortCode } from '../rendezvous/code';
import { deriveMeeting, openMeeting, parseMeetingMessage, sealMeeting, type Meeting } from '../rendezvous/crypto';
import { MeetingGuest, MeetingHost } from '../rendezvous/meeting';
import { signEvent, type MeetingTransport } from '../rendezvous/relayPool';

// Few iterations keep the tests fast; the derivation itself is the same.
const ITER = 1000;
const N = 'a'.repeat(32);

describe('short codes', () => {
  it('generates 8 characters from the unambiguous alphabet', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const code = generateShortCode();
      expect(code).toHaveLength(CODE_LENGTH);
      for (const ch of code) expect(CODE_ALPHABET).toContain(ch);
      seen.add(code);
    }
    expect(seen.size).toBe(300);
    expect(CODE_ALPHABET).not.toMatch(/[01ILOUV]/);
  });

  it('uses every symbol (no bias towards part of the alphabet)', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) for (const ch of generateShortCode()) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    expect(counts.size).toBe(CODE_ALPHABET.length);
    const expected = (2000 * CODE_LENGTH) / CODE_ALPHABET.length;
    for (const n of counts.values()) expect(Math.abs(n - expected)).toBeLessThan(expected * 0.25);
  });

  it('formats and accepts what people type', () => {
    expect(formatShortCode('K7M29QXA')).toBe('K7M2-9QXA');
    expect(normalizeShortCode('k7m2-9qxa')).toBe('K7M29QXA');
    expect(normalizeShortCode(' K7M2 9QXA ')).toBe('K7M29QXA');
    expect(normalizeShortCode('K7M2—9QXA')).toBe('K7M29QXA');
  });

  it('explains bad codes in plain words', () => {
    expect(() => normalizeShortCode('')).toThrow(/Type the 8-character code/);
    expect(() => normalizeShortCode('K7M2-9QX')).toThrow(/exactly 8 characters.*has 7/);
    expect(() => normalizeShortCode('K7M2-9QX0')).toThrow(/never use 0, O, 1/);
    expect(() => normalizeShortCode('K7M2-9QX!')).toThrow(/can’t be part of a code/);
  });
});

describe('meeting encryption', () => {
  it('derives the same meeting from the same code, and a different one from another code', async () => {
    const a = await deriveMeeting('K7M29QXA', ITER);
    const b = await deriveMeeting('K7M29QXA', ITER);
    const c = await deriveMeeting('K7M29QXB', ITER);
    expect(a.topic).toMatch(/^[0-9a-f]{64}$/);
    expect(a.topic).toBe(b.topic);
    expect(c.topic).not.toBe(a.topic);
    const sealed = await sealMeeting(a, { from: 'host', t: 'offer', s: 'invite', n: N });
    expect(await openMeeting(b, sealed)).toEqual({ from: 'host', t: 'offer', s: 'invite', n: N });
    expect(await openMeeting(c, sealed)).toBeNull();
  });

  it('pads every message to the same size and hides its content', async () => {
    const m = await deriveMeeting('K7M29QXA', ITER);
    const join = await sealMeeting(m, { from: 'guest', t: 'join', s: '', n: N });
    const offer = await sealMeeting(m, { from: 'host', t: 'offer', s: 'x'.repeat(1500), n: N });
    expect(join.length).toBe(offer.length);
    expect(offer).not.toContain('xxxx');
  });

  it('rejects tampered, truncated or foreign content', async () => {
    const m = await deriveMeeting('K7M29QXA', ITER);
    const sealed = await sealMeeting(m, { from: 'host', t: 'offer', s: 'invite', n: N });
    const flipped = sealed.slice(0, 40) + (sealed[40] === 'A' ? 'B' : 'A') + sealed.slice(41);
    expect(await openMeeting(m, flipped)).toBeNull();
    expect(await openMeeting(m, sealed.slice(0, 100))).toBeNull();
    expect(await openMeeting(m, 'not base64 !')).toBeNull();
    expect(await openMeeting(m, '')).toBeNull();
    // The topic is bound in: a message copied to another meeting place fails.
    const other: Meeting = { topic: 'f'.repeat(64), key: m.key };
    expect(await openMeeting(other, sealed)).toBeNull();
  });

  it('accepts only the three exact message shapes', () => {
    expect(parseMeetingMessage(JSON.stringify({ from: 'guest', t: 'join', s: '', n: N }))).not.toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'host', t: 'join', s: '', n: N }))).toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'guest', t: 'join', s: 'x', n: N }))).toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'guest', t: 'offer', s: 'x', n: N }))).toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'host', t: 'offer', s: '', n: N }))).toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'guest', t: 'answer', s: 'x', n: 'zz' }))).toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'guest', t: 'answer', s: 'x', n: N, extra: 1 }))).toBeNull();
    expect(parseMeetingMessage(JSON.stringify({ from: 'guest', t: 'answer', s: 'x'.repeat(49 * 1024), n: N }))).toBeNull();
    expect(parseMeetingMessage('[]')).toBeNull();
    expect(parseMeetingMessage('{')).toBeNull();
  });
});

describe('relay events', () => {
  it('are valid NIP-01 events signed by a fresh one-time key', async () => {
    const topic = '1'.repeat(64);
    const a = await signEvent(topic, 'hello');
    const b = await signEvent(topic, 'hello');
    expect(a.pubkey).not.toBe(b.pubkey);
    expect(a.tags[0]).toEqual(['x', topic]);
    expect(a.tags[1]?.[0]).toBe('expiration');
    const serial = JSON.stringify([0, a.pubkey, a.created_at, a.kind, a.tags, a.content]);
    const id = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(serial)));
    expect(a.id).toBe(toHex(id));
    expect(schnorr.verify(fromHex(a.sig), id, fromHex(a.pubkey))).toBe(true);
  });
});

/** A meeting point in memory: every published message reaches every member, including the sender. */
function hub() {
  const members = new Set<MeetingTransport>();
  const log: string[] = [];
  const make = (): MeetingTransport => {
    const t: MeetingTransport = {
      onMessage: null,
      publish(content) {
        log.push(content);
        for (const m of members) queueMicrotask(() => m.onMessage?.(content));
      },
      close() {
        members.delete(t);
      },
    };
    members.add(t);
    return t;
  };
  return { make, log };
}

describe('meeting exchange', () => {
  it('carries the invite to the guest and the response back to the host', async () => {
    const meeting = await deriveMeeting('K7M29QXA', ITER);
    const { make, log } = hub();
    const answers: string[] = [];
    const host = new MeetingHost(make(), meeting, Promise.resolve('INVITE'), (response) => {
      answers.push(response);
      return Promise.resolve(true);
    });
    const offers: string[] = [];
    const guest = new MeetingGuest(
      make(),
      meeting,
      (invite) => {
        offers.push(invite);
        return Promise.resolve('RESPONSE');
      },
      (error) => {
        throw error;
      },
    );
    guest.start();
    await vi.waitFor(() => expect(answers).toEqual(['RESPONSE']), { timeout: 5000, interval: 10 });
    expect(offers).toEqual(['INVITE']);
    // Nothing readable ever went through the meeting point.
    for (const content of log) {
      expect(content).not.toContain('INVITE');
      expect(content).not.toContain('RESPONSE');
    }
    host.stop();
    guest.stop();
  });

  it('ignores a guest that uses a different code', async () => {
    const hostMeeting = await deriveMeeting('K7M29QXA', ITER);
    const wrong = await deriveMeeting('K7M29QXB', ITER);
    const { make } = hub();
    const onAnswer = vi.fn(() => Promise.resolve(true));
    const host = new MeetingHost(make(), hostMeeting, Promise.resolve('INVITE'), onAnswer);
    const onOffer = vi.fn(() => Promise.resolve('RESPONSE'));
    const guest = new MeetingGuest(make(), wrong, onOffer, () => undefined);
    guest.start();
    await new Promise((r) => setTimeout(r, 200));
    expect(onOffer).not.toHaveBeenCalled();
    expect(onAnswer).not.toHaveBeenCalled();
    host.stop();
    guest.stop();
  });

  it('accepts only one answer, even if a second guest knows the code', async () => {
    const meeting = await deriveMeeting('K7M29QXA', ITER);
    const { make } = hub();
    const answers: string[] = [];
    const host = new MeetingHost(make(), meeting, Promise.resolve('INVITE'), (response) => {
      answers.push(response);
      return Promise.resolve(true);
    });
    const g1 = new MeetingGuest(make(), meeting, () => Promise.resolve('FIRST'), () => undefined);
    g1.start();
    await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 5000, interval: 10 });
    const g2 = new MeetingGuest(make(), meeting, () => Promise.resolve('SECOND'), () => undefined);
    g2.start();
    await new Promise((r) => setTimeout(r, 300));
    expect(answers).toEqual(['FIRST']);
    for (const p of [host, g1, g2]) p.stop();
  });
});
