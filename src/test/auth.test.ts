import { describe, expect, it } from 'vitest';
import { Authenticator, type AuthState, type Role } from '../auth/authenticator';
import { deriveSafetyCode, formatSafetyCode } from '../auth/safetyCode';
import type { ControlMessage } from '../protocol/messages';

const FP_A = ['sha-256 ' + 'AA:'.repeat(31) + 'AA'];
const FP_B = ['sha-256 ' + 'BB:'.repeat(31) + 'BB'];
const FP_M1 = ['sha-256 ' + 'C1:'.repeat(31) + 'C1'];
const FP_M2 = ['sha-256 ' + 'C2:'.repeat(31) + 'C2'];
const SESSION = 'f'.repeat(64);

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

  it('detects a reveal that does not match the commitment', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    await offerer.auth.start();
    await offerer.auth.handle({ t: 'auth-commit', c: '1'.repeat(64) });
    await expect(offerer.auth.handle({ t: 'auth-reveal', n: '2'.repeat(64) })).rejects.toMatchObject({ code: 'auth-failed' });
    expect(offerer.auth.current.phase).toBe('failed');
  });

  it('rejects out-of-order security messages', async () => {
    const offerer = side('offerer', FP_A, FP_B);
    await offerer.auth.start();
    await expect(offerer.auth.handle({ t: 'auth-reveal', n: '2'.repeat(64) })).rejects.toMatchObject({ code: 'protocol-violation' });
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
    };
    const code = await deriveSafetyCode(base);
    expect(await deriveSafetyCode({ ...base, session: 'e'.repeat(64) })).not.toBe(code);
    expect(await deriveSafetyCode({ ...base, answererFingerprints: FP_M1 })).not.toBe(code);
    expect(await deriveSafetyCode({ ...base, offererNonce: new Uint8Array(32).fill(3) })).not.toBe(code);
    expect(formatSafetyCode('12345678')).toBe('1234 5678');
  });
});
