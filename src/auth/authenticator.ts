import { fromHex, toHex, bytesEqual } from '../lib/bytes';
import { AppError } from '../lib/errors';
import { randomBytes } from '../lib/random';
import type { ControlMessage } from '../protocol/messages';
import { deriveSafetyCode, nonceCommitment } from './safetyCode';

export type Role = 'offerer' | 'answerer';

export type AuthState =
  | { phase: 'exchanging' }
  | { phase: 'compare'; safetyCode: string; localConfirmed: boolean; remoteConfirmed: boolean }
  | { phase: 'authenticated'; safetyCode: string }
  | { phase: 'failed'; error: AppError };

export interface AuthenticatorOptions {
  role: Role;
  session: string;
  offererFingerprints: readonly string[];
  answererFingerprints: readonly string[];
  send: (message: ControlMessage) => void;
  onState: (state: AuthState) => void;
}

/**
 * Message flow (all over the DTLS-encrypted DataChannel):
 *
 *   answerer → offerer   auth-commit  c = H(nonceB)
 *   offerer  → answerer  auth-nonce   nonceA
 *   answerer → offerer   auth-reveal  nonceB          (offerer checks H(nonceB) = c)
 *   both derive the safety code and show it; each person compares it with the
 *   other person and presses “Codes match”, which sends auth-confirm.
 *
 * File transfer stays locked until both sides have confirmed.
 */
export class Authenticator {
  private state: AuthState = { phase: 'exchanging' };
  private step: 'await-commit' | 'await-nonce' | 'await-reveal' | 'done' = 'await-commit';
  private ownNonce: Uint8Array<ArrayBuffer> | null = null;
  private peerCommitment: Uint8Array | null = null;
  /** Serialises async handling so messages are processed strictly in order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: AuthenticatorOptions) {}

  get current(): AuthState {
    return this.state;
  }

  get isAuthenticated(): boolean {
    return this.state.phase === 'authenticated';
  }

  async start(): Promise<void> {
    if (this.options.role === 'answerer') {
      this.ownNonce = randomBytes(32);
      this.step = 'await-nonce';
      const commitment = await nonceCommitment(this.ownNonce);
      this.options.send({ t: 'auth-commit', c: toHex(commitment) });
    } else {
      this.step = 'await-commit';
    }
  }

  /** Feed an auth-* message. Throws AppError on any out-of-order or invalid message. */
  handle(message: ControlMessage): Promise<void> {
    const run = this.queue.then(() => this.process(message));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The local person says the codes match. */
  confirm(): void {
    if (this.state.phase !== 'compare' || this.state.localConfirmed) return;
    this.options.send({ t: 'auth-confirm' });
    this.update({ ...this.state, localConfirmed: true });
  }

  /** The local person says the codes do not match. */
  reject(): void {
    if (this.state.phase === 'failed') return;
    this.options.send({ t: 'auth-reject' });
    this.fail(new AppError('auth-failed', 'You reported that the safety codes did not match. The connection was closed.'));
  }

  private async process(message: ControlMessage): Promise<void> {
    if (this.state.phase === 'failed') return;
    const { role } = this.options;

    switch (message.t) {
      case 'auth-commit': {
        if (role !== 'offerer' || this.step !== 'await-commit') throw outOfOrder(message.t);
        this.peerCommitment = fromHex(message.c);
        this.ownNonce = randomBytes(32);
        this.step = 'await-reveal';
        this.options.send({ t: 'auth-nonce', n: toHex(this.ownNonce) });
        return;
      }
      case 'auth-nonce': {
        if (role !== 'answerer' || this.step !== 'await-nonce' || !this.ownNonce) throw outOfOrder(message.t);
        const ownNonce = this.ownNonce;
        this.step = 'done';
        this.options.send({ t: 'auth-reveal', n: toHex(ownNonce) });
        await this.showCode(fromHex(message.n), ownNonce);
        return;
      }
      case 'auth-reveal': {
        if (role !== 'offerer' || this.step !== 'await-reveal' || !this.ownNonce || !this.peerCommitment) {
          throw outOfOrder(message.t);
        }
        const answererNonce = fromHex(message.n);
        const expected = await nonceCommitment(answererNonce);
        if (!bytesEqual(expected, this.peerCommitment)) {
          const error = new AppError('auth-failed', 'The other device failed the security check. The connection was closed.');
          this.fail(error);
          throw error;
        }
        this.step = 'done';
        await this.showCode(this.ownNonce, answererNonce);
        return;
      }
      case 'auth-confirm': {
        if (this.state.phase !== 'compare' || this.state.remoteConfirmed) throw outOfOrder(message.t);
        this.update({ ...this.state, remoteConfirmed: true });
        return;
      }
      case 'auth-reject': {
        this.fail(new AppError('auth-rejected', 'The other person reported that the safety codes did not match. The connection was closed.'));
        return;
      }
      default:
        throw outOfOrder(message.t);
    }
  }

  private async showCode(offererNonce: Uint8Array, answererNonce: Uint8Array): Promise<void> {
    const safetyCode = await deriveSafetyCode({
      session: this.options.session,
      offererFingerprints: this.options.offererFingerprints,
      answererFingerprints: this.options.answererFingerprints,
      offererNonce,
      answererNonce,
    });
    // Nonces are no longer needed; drop references so they can be collected.
    this.ownNonce = null;
    this.peerCommitment = null;
    this.update({ phase: 'compare', safetyCode, localConfirmed: false, remoteConfirmed: false });
  }

  private update(next: AuthState): void {
    if (next.phase === 'compare' && next.localConfirmed && next.remoteConfirmed) {
      next = { phase: 'authenticated', safetyCode: next.safetyCode };
    }
    this.state = next;
    this.options.onState(next);
  }

  private fail(error: AppError): void {
    this.ownNonce = null;
    this.peerCommitment = null;
    this.update({ phase: 'failed', error });
  }
}

function outOfOrder(type: string): AppError {
  return new AppError('protocol-violation', 'The other device sent an unexpected security message. The connection was closed.', {
    cause: new Error(`Unexpected ${type}`),
  });
}
