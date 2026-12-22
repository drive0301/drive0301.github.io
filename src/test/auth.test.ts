import { describe, expect, it } from 'vitest';
import { Authenticator, type AuthState, type Role } from '../auth/authenticator';
import { generatePqKeyPair, PQ_CIPHERTEXT_BYTES, PQ_PUBLIC_KEY_BYTES } from '../auth/postQuantum';
import {
  commitment,
  deriveSafetyCode,
  deriveSessionKeys,
  formatSafetyCode,
  generateEcdhKeyPair,
  importPeerPublicKey,
  transcriptHash,
} from '../auth/safetyCode';
import { MESSAGE_KIND, SecureChannel } from '../auth/secureChannel';
import { toHex, utf8 } from '../lib/bytes';
import { parseControlMessage, type ControlMessage } from '../protocol/messages';

const FP_A = ['sha-256 ' + 'AA:'.repeat(31) + 'AA'];
const FP_B = ['sha-256 ' + 'BB:'.repeat(31) + 'BB'];
const FP_M1 = ['sha-256 ' + 'C1:'.repeat(31) + 'C1'];
const FP_M2 = ['sha-256 ' + 'C2:'.repeat(31) + 'C2'];
const SESSION = 'f'.repeat(64);
/** A valid-looking P-256 point that is not on the curve. */
const OFF_CURVE_KEY = '04' + 'ff'.repeat(64);

async function realPublicKeyHex(): Promise<string> {
  return toHex((await generateEcdhKeyPair()).publicRaw);
}

/** Any well-formed ML-KEM-768 ciphertext (the content does not matter for these tests). */
const SOME_PQ_CIPHERTEXT = '00'.repeat(PQ_CIPHERTEXT_BYTES);
/** Right length, but every coefficient is out of range: FIPS 203 says reject it. */
const INVALID_PQ_KEY = 'ff'.repeat(PQ_PUBLIC_KEY_BYTES);

interface Side {
  auth: Authenticator;
  states: AuthState[];
  outbox: ControlMessage[];
}

function side(role: Role, offererFingerprints: string[], answererFingerprints: string[], session = SESSION): Side {
  const states: AuthState[] = [];
  const outbox: ControlMessage[] = [];
  const auth = new Authenticator({
    role,
    session,
    offererFingerprints,
    answererFingerprints,
    send: (m) => outbox.push(m),
    onState: (s) => states.push(s),
  });
  return { auth, states, outbox };
}

/** Deliver queued messages between two sides until both outboxes are empty. */
async function pump(a: Side, b: Side): Promise<void> {
  for (let guard = 0; guard < 20 && (a.outbox.length > 0 || b.outbox.length > 0); guard++) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const messages = from.outbox.splice(0);
      for (const message of messages) await to.auth.handle(message);
    }
  }
}

function codeOf(s: Side): string | null {
  const state = s.auth.current;
  return state.phase === 'compare' || state.phase === 'authenticated' ? state.safetyCode : null;
}

describe('peer authentication', () => {
  it('both honest sides derive the same 8-digit safety code', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    const answerer = side('answerer', FP_A, FP_B);
    await offerer.auth.start();
    await answerer.auth.start();
    await pump(offerer, answerer);
    expect(codeOf(offerer)).toMatch(/^\d{8}$/);
    expect(codeOf(offerer)).toBe(codeOf(answerer));
  });

  it('only unlocks after both people confirm', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    const answerer = side('answerer', FP_A, FP_B);
    await offerer.auth.start();
    await answerer.auth.start();
    await pump(offerer, answerer);
    offerer.auth.confirm();
    await pump(offerer, answerer);
    expect(offerer.auth.isAuthenticated).toBe(false);
    expect(answerer.auth.isAuthenticated).toBe(false);
    answerer.auth.confirm();
    await pump(offerer, answerer);
    expect(offerer.auth.isAuthenticated).toBe(true);
    expect(answerer.auth.isAuthenticated).toBe(true);
  });

  it('a man in the middle with his own DTLS certificates produces different codes on each side', async () => {
    // Alice ⇄ Mallory (as answerer)      Mallory (as offerer) ⇄ Bob
    const alice = side('offerer', FP_A, FP_M1);
    const malloryToAlice = side('answerer', FP_A, FP_M1);
    const malloryToBob = side('offerer', FP_M2, FP_B);
    const bob = side('answerer', FP_M2, FP_B);
    for (const s of [alice, malloryToAlice, malloryToBob, bob]) await s.auth.start();
    await pump(alice, malloryToAlice);
    await pump(malloryToBob, bob);
    expect(codeOf(alice)).not.toBeNull();
    expect(codeOf(bob)).not.toBeNull();
    expect(codeOf(alice)).not.toBe(codeOf(bob));
  });

  it('a man in the middle who relays DTLS but swaps encryption keys still produces different codes', async () => {
    // Same DTLS fingerprints everywhere: only the ECDH keys and nonces differ.
    const alice = side('offerer', FP_A, FP_B);
    const malloryToAlice = side('answerer', FP_A, FP_B);
    const malloryToBob = side('offerer', FP_A, FP_B);
    const bob = side('answerer', FP_A, FP_B);
    for (const s of [alice, malloryToAlice, malloryToBob, bob]) await s.auth.start();
    await pump(alice, malloryToAlice);
    await pump(malloryToBob, bob);
    expect(codeOf(alice)).not.toBe(codeOf(bob));
  });

  it('detects a reveal that does not match the commitment', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    await offerer.auth.start();
    const nonce = new Uint8Array(32).fill(7);
    const key = await realPublicKeyHex();
    // Commit to one key, then reveal a different one.
    await offerer.auth.handle({ t: 'auth-commit', c: toHex(await commitment(nonce, (await generateEcdhKeyPair()).publicRaw)) });
    await expect(offerer.auth.handle({ t: 'auth-reveal', n: toHex(nonce), k: key, q: SOME_PQ_CIPHERTEXT })).rejects.toMatchObject({ code: 'auth-failed' });
    expect(offerer.auth.current.phase).toBe('failed');
  });

  it('refuses an encryption key that is not a valid curve point', async () => {
    const answerer = side('answerer', FP_A, FP_B);
    await answerer.auth.start();
    const q = toHex(generatePqKeyPair().publicKey);
    await expect(answerer.auth.handle({ t: 'auth-nonce', n: '3'.repeat(64), k: OFF_CURVE_KEY, q })).rejects.toMatchObject({ code: 'protocol-violation' });
    expect(answerer.auth.sessionKeys).toBeNull();
  });

  it('refuses a post-quantum key that is not a valid ML-KEM-768 key, before answering', async () => {
    const answerer = side('answerer', FP_A, FP_B);
    await answerer.auth.start();
    answerer.outbox.splice(0); // the commitment
    await expect(
      answerer.auth.handle({ t: 'auth-nonce', n: '3'.repeat(64), k: await realPublicKeyHex(), q: INVALID_PQ_KEY }),
    ).rejects.toMatchObject({ code: 'protocol-violation' });
    expect(answerer.outbox).toHaveLength(0);
    expect(answerer.auth.current.phase).toBe('exchanging');
  });

  it('security messages without the post-quantum part, or with the wrong size, are refused', () => {
    const n = '1'.repeat(64);
    const k = '04' + 'a'.repeat(128);
    const q = 'b'.repeat(PQ_PUBLIC_KEY_BYTES * 2);
    expect(parseControlMessage(JSON.stringify({ t: 'auth-nonce', n, k, q }))).toMatchObject({ t: 'auth-nonce' });
    expect(() => parseControlMessage(JSON.stringify({ t: 'auth-nonce', n, k }))).toThrow();
    expect(() => parseControlMessage(JSON.stringify({ t: 'auth-nonce', n, k, q: q.slice(2) }))).toThrow();
    expect(() => parseControlMessage(JSON.stringify({ t: 'auth-nonce', n, k, q: q.toUpperCase() }))).toThrow();
    // A ciphertext is a different size from a public key: each is only accepted where it belongs.
    expect(() => parseControlMessage(JSON.stringify({ t: 'auth-reveal', n, k, q }))).toThrow();
    expect(parseControlMessage(JSON.stringify({ t: 'auth-reveal', n, k, q: SOME_PQ_CIPHERTEXT }))).toMatchObject({ t: 'auth-reveal' });
  });

  it('a changed post-quantum ciphertext gives the two sides different keys, so nothing can be read', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    const answerer = side('answerer', FP_A, FP_B);
    await offerer.auth.start();
    await answerer.auth.start();
    // Run the exchange by hand and flip one bit of the ciphertext on its way.
    for (let guard = 0; guard < 10 && (offerer.outbox.length > 0 || answerer.outbox.length > 0); guard++) {
      for (const m of offerer.outbox.splice(0)) await answerer.auth.handle(m);
      for (const m of answerer.outbox.splice(0)) {
        if (m.t === 'auth-reveal') {
          const flipped = (parseInt(m.q[0]!, 16) ^ 1).toString(16);
          await offerer.auth.handle({ ...m, q: flipped + m.q.slice(1) });
        } else {
          await offerer.auth.handle(m);
        }
      }
    }
    offerer.auth.confirm();
    answerer.auth.confirm();
    await pump(offerer, answerer);
    const a = offerer.auth.sessionKeys!;
    const b = answerer.auth.sessionKeys!;
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const sealed = await new SecureChannel(a.send, a.receive).seal(MESSAGE_KIND.control, utf8('secret'));
    await expect(new SecureChannel(b.send, b.receive).open(sealed.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('session keys depend on the post-quantum secret, not only on P-256', async () => {
    const mine = await generateEcdhKeyPair();
    const theirs = await generateEcdhKeyPair();
    const peer = await importPeerPublicKey(theirs.publicRaw);
    const transcript = new Uint8Array(32).fill(9);
    const ct = new Uint8Array(PQ_CIPHERTEXT_BYTES);
    const keysWith = (secret: Uint8Array) => deriveSessionKeys('offerer', mine.privateKey, peer, secret, ct, transcript);
    const one = await keysWith(new Uint8Array(32).fill(1));
    const same = await keysWith(new Uint8Array(32).fill(1));
    const other = await keysWith(new Uint8Array(32).fill(2));
    const sealed = await new SecureChannel(one.send, one.receive).seal(MESSAGE_KIND.control, utf8('x'));
    // Same inputs → same key (the "send" key opens with a channel whose "receive" is the same key).
    await expect(new SecureChannel(same.receive, same.send).open(sealed.buffer)).resolves.toBeDefined();
    await expect(new SecureChannel(other.receive, other.send).open(sealed.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('gives matching per-direction session keys only after both people confirm', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    const answerer = side('answerer', FP_A, FP_B);
    await offerer.auth.start();
    await answerer.auth.start();
    await pump(offerer, answerer);
    expect(offerer.auth.sessionKeys).toBeNull();
    offerer.auth.confirm();
    answerer.auth.confirm();
    await pump(offerer, answerer);
    const a = offerer.auth.sessionKeys!;
    const b = answerer.auth.sessionKeys!;
    expect(a.send.extractable).toBe(false);
    const toAnswerer = new SecureChannel(a.send, a.receive);
    const toOfferer = new SecureChannel(b.send, b.receive);
    const there = await toOfferer.open((await toAnswerer.seal(MESSAGE_KIND.control, utf8('hello'))).buffer);
    expect(new TextDecoder().decode(there.data)).toBe('hello');
    const back = await toAnswerer.open((await toOfferer.seal(MESSAGE_KIND.frame, utf8('reply'))).buffer);
    expect(back.kind).toBe(MESSAGE_KIND.frame);
    expect(new TextDecoder().decode(back.data)).toBe('reply');
    // A message can't be reflected back to its sender: each direction has its own key.
    const reflected = await toAnswerer.seal(MESSAGE_KIND.control, utf8('x'));
    await expect(new SecureChannel(a.receive, a.receive).open(reflected.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('refuses to start without both DTLS fingerprints (fails closed)', async () => {
    await expect(side('offerer', FP_A, []).auth.start()).rejects.toMatchObject({ code: 'auth-failed' });
    await expect(side('answerer', [], FP_B).auth.start()).rejects.toMatchObject({ code: 'auth-failed' });
  });

  it('rejects out-of-order security messages', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    await offerer.auth.start();
    await expect(
      offerer.auth.handle({ t: 'auth-reveal', n: '2'.repeat(64), k: await realPublicKeyHex(), q: SOME_PQ_CIPHERTEXT }),
    ).rejects.toMatchObject({ code: 'protocol-violation' });
    const answerer = side('answerer', FP_A, FP_B);
    await answerer.auth.start();
    await expect(answerer.auth.handle({ t: 'auth-confirm' })).rejects.toMatchObject({ code: 'protocol-violation' });
    await expect(answerer.auth.handle({ t: 'auth-commit', c: '1'.repeat(64) })).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('closes when the other person reports a mismatch', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    const answerer = side('answerer', FP_A, FP_B);
    await offerer.auth.start();
    await answerer.auth.start();
    await pump(offerer, answerer);
    answerer.auth.reject();
    await pump(offerer, answerer);
    expect(offerer.auth.current).toMatchObject({ phase: 'failed', error: { code: 'auth-rejected' } });
  });

  it('safety code depends on every input', async () => {
    const base = {
      session: SESSION,
      offererFingerprints: FP_A,
      answererFingerprints: FP_B,
      offererNonce: new Uint8Array(32).fill(1),
      answererNonce: new Uint8Array(32).fill(2),
      offererPublicKey: new Uint8Array(65).fill(4),
      answererPublicKey: new Uint8Array(65).fill(5),
      offererPqKey: new Uint8Array(PQ_PUBLIC_KEY_BYTES).fill(7),
    };
    const codeFor = async (input: typeof base) => deriveSafetyCode(await transcriptHash(input));
    const code = await codeFor(base);
    expect(code).toMatch(/^\d{8}$/);
    expect(await codeFor({ ...base })).toBe(code);
    expect(await codeFor({ ...base, session: 'e'.repeat(64) })).not.toBe(code);
    expect(await codeFor({ ...base, answererFingerprints: FP_M1 })).not.toBe(code);
    expect(await codeFor({ ...base, offererNonce: new Uint8Array(32).fill(3) })).not.toBe(code);
    expect(await codeFor({ ...base, answererPublicKey: new Uint8Array(65).fill(6) })).not.toBe(code);
    expect(await codeFor({ ...base, offererPqKey: new Uint8Array(PQ_PUBLIC_KEY_BYTES).fill(8) })).not.toBe(code);
    // Swapping the roles' keys must change the code too.
    expect(await codeFor({ ...base, offererPublicKey: base.answererPublicKey, answererPublicKey: base.offererPublicKey })).not.toBe(code);
    expect(formatSafetyCode('12345678')).toBe('1234 5678');
  });
});
