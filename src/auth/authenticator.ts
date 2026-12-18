import { bytesEqual, fromHex, toHex } from '../lib/bytes';
import { AppError } from '../lib/errors';
import { randomBytes } from '../lib/random';
import type { ControlMessage } from '../protocol/messages';
import {
  commitment,
  deriveSafetyCode,
  deriveSessionKeys,
  generateEcdhKeyPair,
  importPeerPublicKey,
  transcriptHash,
  type SessionKeys,
} from './safetyCode';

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

interface Ephemeral {
  privateKey: CryptoKey;
  publicRaw: Uint8Array<ArrayBuffer>;
  nonce: Uint8Array<ArrayBuffer>;
}

/**
 * Message flow (inside the DTLS-encrypted DataChannel):
 *
 *   answerer → offerer   auth-commit  c = H(nonceB ‖ keyB)
 *   offerer  → answerer  auth-nonce   nonceA, keyA           (ECDH P-256 public key)
 *   answerer → offerer   auth-reveal  nonceB, keyB           (offerer checks the commitment)
 *
 * Both sides then derive the transcript, the 8-digit safety code and the
 * per-direction AES-256-GCM session keys. Each person compares the code with
 * the other person and presses “Codes match”, which sends auth-confirm.
 * File transfer stays locked until both sides have confirmed.
 */
export class Authenticator {
  private state: AuthState = { phase: 'exchanging' };
  private step: 'await-commit' | 'await-nonce' | 'await-reveal' | 'done' = 'await-commit';
  private own: Ephemeral | null = null;
  private peerCommitment: Uint8Array | null = null;
  private keys: SessionKeys | null = null;
  /** Serialises async handling so messages are processed strictly in order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: AuthenticatorOptions) {}

  get current(): AuthState {
    return this.state;
  }

  get isAuthenticated(): boolean {
    return this.state.phase === 'authenticated';
  }

  /** Per-direction AES-GCM keys; available only once both people have confirmed the safety code. */
  get sessionKeys(): SessionKeys | null {
    return this.isAuthenticated ? this.keys : null;
  }

  /** Generate this side's ephemeral key. Messages that arrive meanwhile wait in the queue. */
  start(): Promise<void> {
    const run = this.queue.then(() => this.begin());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async begin(): Promise<void> {
    // Fail closed: a safety code without both certificates would not protect anything.
    if (this.options.offererFingerprints.length === 0 || this.options.answererFingerprints.length === 0) {
      throw new AppError('auth-failed', 'The security check could not start because connection details were missing. The connection was closed.');
    }
    const pair = await generateEcdhKeyPair();
    this.own = { privateKey: pair.privateKey, publicRaw: pair.publicRaw, nonce: randomBytes(32) };
    if (this.options.role === 'answerer') {
      this.step = 'await-nonce';
      const c = await commitment(this.own.nonce, this.own.publicRaw);
      this.options.send({ t: 'auth-commit', c: toHex(c) });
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

  /** Forget all key material (connection closed). */
  destroy(): void {
    this.own = null;
    this.keys = null;
    this.peerCommitment = null;
  }

  private async process(message: ControlMessage): Promise<void> {
    if (this.state.phase === 'failed') return;
    const { role } = this.options;
    // start() must have finished before any message is handled.
    const own = this.own;

    switch (message.t) {
      case 'auth-commit': {
        if (role !== 'offerer' || this.step !== 'await-commit' || !own) throw outOfOrder(message.t);
        this.peerCommitment = fromHex(message.c);
        this.step = 'await-reveal';
        this.options.send({ t: 'auth-nonce', n: toHex(own.nonce), k: toHex(own.publicRaw) });
        return;
      }
      case 'auth-nonce': {
        if (role !== 'answerer' || this.step !== 'await-nonce' || !own) throw outOfOrder(message.t);
        this.step = 'done';
        this.options.send({ t: 'auth-reveal', n: toHex(own.nonce), k: toHex(own.publicRaw) });
        await this.finish(fromHex(message.n), own.nonce, fromHex(message.k), own.publicRaw, message.k);
        return;
      }
      case 'auth-reveal': {
        if (role !== 'offerer' || this.step !== 'await-reveal' || !own || !this.peerCommitment) throw outOfOrder(message.t);
        const answererNonce = fromHex(message.n);
        const answererKey = fromHex(message.k);
        const expected = await commitment(answererNonce, answererKey);
        if (!bytesEqual(expected, this.peerCommitment)) {
          const error = new AppError('auth-failed', 'The other device failed the security check. The connection was closed.');
          this.fail(error);
          throw error;
        }
        this.step = 'done';
        await this.finish(own.nonce, answererNonce, own.publicRaw, answererKey, message.k);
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

  private async finish(
    offererNonce: Uint8Array,
    answererNonce: Uint8Array,
    offererKey: Uint8Array,
    answererKey: Uint8Array,
    peerKeyHex: string,
  ): Promise<void> {
    const own = this.own;
    if (!own) throw outOfOrder('finish');
    let peerPublic: CryptoKey;
    try {
      peerPublic = await importPeerPublicKey(fromHex(peerKeyHex));
    } catch (error) {
      throw new AppError('protocol-violation', 'The other device sent an invalid encryption key. The connection was closed.', { cause: error });
    }
    const transcript = await transcriptHash({
      session: this.options.session,
      offererFingerprints: this.options.offererFingerprints,
      answererFingerprints: this.options.answererFingerprints,
      offererNonce,
      answererNonce,
      offererPublicKey: offererKey,
      answererPublicKey: answererKey,
    });
    this.keys = await deriveSessionKeys(this.options.role, own.privateKey, peerPublic, transcript);
    const safetyCode = await deriveSafetyCode(transcript);
    // The private key and nonces have done their job; drop them.
    this.own = null;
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
    this.destroy();
    this.update({ phase: 'failed', error });
  }
}

function outOfOrder(type: string): AppError {
  return new AppError('protocol-violation', 'The other device sent an unexpected security message. The connection was closed.', {
    cause: new Error(`Unexpected ${type}`),
  });
}
