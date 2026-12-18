import { AUTH, TRANSFER } from '../config';
import { Authenticator, type AuthState } from '../auth/authenticator';
import { MESSAGE_KIND, SEAL_OVERHEAD_BYTES, SecureChannel, type MessageKind } from '../auth/secureChannel';
import { utf8 } from '../lib/bytes';
import { AppError, userMessage } from '../lib/errors';
import { randomId } from '../lib/random';
import { MessageRateLimiter, parseControlMessage, serializeControlMessage, type ControlMessage } from '../protocol/messages';
import { FINAL_STATUSES, TransferManager, type ReceivedFile, type TransferView } from '../transfer/manager';
import { openIncomingStorage, type IncomingStorage } from '../transfer/storage';
import {
  buildRtcConfiguration,
  loadNetworkSettings,
  saveNetworkSettings,
  validateNetworkSettings,
  type NetworkSettings,
} from '../webrtc/iceConfig';
import { PeerLink, type Role } from '../webrtc/peerLink';
import { readRouteInfo, type RouteInfo } from '../webrtc/routeInfo';

/**
 * Connection phases. The UI derives every status label from this, so it can
 * never claim a connection that does not exist yet.
 */
export type Phase =
  | 'idle' // no connection
  | 'creating-invite' // gathering network candidates for the invite
  | 'awaiting-response' // invite shown; waiting for the response code to be pasted
  | 'joining' // processing a pasted invite
  | 'awaiting-connection' // response shown; waiting for the other device to connect
  | 'connecting' // response applied; ICE + DTLS in progress
  | 'verifying' // encrypted channel open; safety-code check in progress
  | 'connected'; // authenticated: transfers allowed

export interface QueuedFile {
  readonly id: string;
  readonly file: File;
}

export interface Snapshot {
  readonly phase: Phase;
  readonly role: Role | null;
  readonly inviteCode: string | null;
  readonly inviteExpiresAt: number | null;
  readonly responseCode: string | null;
  readonly auth: AuthState | null;
  readonly unstable: boolean;
  readonly route: RouteInfo | null;
  /** Why the last connection ended or failed. Never contains secrets. */
  readonly connectionMessage: { kind: 'error' | 'info'; text: string } | null;
  readonly queue: readonly QueuedFile[];
  readonly queueMessage: string | null;
  readonly transfers: readonly TransferView[];
  readonly received: readonly ReceivedFile[];
  readonly settings: NetworkSettings;
  readonly storage: { mode: 'disk' | 'memory'; maxFileBytes: number } | null;
}

export class SessionController {
  private snapshot: Snapshot;
  private readonly listeners = new Set<() => void>();
  private link: PeerLink | null = null;
  private authenticator: Authenticator | null = null;
  /** AES-256-GCM layer inside DTLS; exists only after both people confirmed the safety code. */
  private channel: SecureChannel | null = null;
  /** Every incoming message is handled strictly in arrival order through this chain. */
  private inbound: Promise<void> = Promise.resolve();
  /** Sealed messages leave strictly in the order they were sealed through this chain. */
  private outbound: Promise<void> = Promise.resolve();
  /** Plaintext bytes sealed but not yet handed to the DataChannel. */
  private pendingOutBytes = 0;
  private manager: TransferManager | null = null;
  private storage: IncomingStorage | null = null;
  private storageReady: Promise<IncomingStorage> | null = null;
  private pastTransfers: TransferView[] = [];
  private limiter = new MessageRateLimiter();
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Increments for every new connection attempt so stale async results are ignored. */
  private generation = 0;

  constructor() {
    this.snapshot = {
      phase: 'idle',
      role: null,
      inviteCode: null,
      inviteExpiresAt: null,
      responseCode: null,
      auth: null,
      unstable: false,
      route: null,
      connectionMessage: null,
      queue: [],
      queueMessage: null,
      transfers: [],
      received: [],
      settings: loadNetworkSettings(),
      storage: null,
    };
  }

  // ───────────── store interface for React (useSyncExternalStore) ─────────────

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): Snapshot => this.snapshot;

  /** Read the phase fresh (it can change while an async step is waiting). */
  private currentPhase(): Phase {
    return this.snapshot.phase;
  }

  private set(patch: Partial<Snapshot>, immediate = true): void {
    this.snapshot = { ...this.snapshot, ...patch };
    if (immediate) this.emit();
    else this.scheduleEmit();
  }

  private emit(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    for (const listener of this.listeners) listener();
  }

  /** Progress updates arrive per chunk; batch them to ~10 renders per second. */
  private scheduleEmit(): void {
    this.emitTimer ??= setTimeout(() => {
      this.emitTimer = null;
      this.emit();
    }, 100);
  }

  // ───────────── startup / shutdown ─────────────

  async init(): Promise<void> {
    if (!isSupportedBrowser()) {
      this.set({
        connectionMessage: {
          kind: 'error',
          text: 'This browser is missing features the app needs (WebRTC DataChannels, Web Crypto or compression streams). Use a current version of Chrome, Edge, Firefox or Safari over HTTPS.',
        },
      });
      return;
    }
    const storage = await this.ensureStorage();
    this.set({ storage: { mode: storage.mode, maxFileBytes: storage.maxFileBytes } });
  }

  private ensureStorage(): Promise<IncomingStorage> {
    this.storageReady ??= openIncomingStorage().then((storage) => {
      this.storage = storage;
      return storage;
    });
    return this.storageReady;
  }

  /** Called when the page is closing: tell the peer, close the connection, delete temporary files. */
  shutdown(): void {
    this.disconnect(null, true);
    void this.storage?.dispose();
  }

  // ───────────── settings ─────────────

  updateSettings(settings: NetworkSettings): string | null {
    const problem = validateNetworkSettings(settings);
    this.set({ settings });
    if (problem === null) saveNetworkSettings(settings);
    return problem;
  }

  // ───────────── connection flow ─────────────

  /** Sender side, step 1. */
  async createInvite(): Promise<void> {
    if (this.snapshot.phase !== 'idle') return;
    const problem = validateNetworkSettings(this.snapshot.settings);
    if (problem) {
      this.set({ connectionMessage: { kind: 'error', text: problem } });
      return;
    }
    const generation = ++this.generation;
    this.set({ phase: 'creating-invite', role: 'offerer', connectionMessage: null });
    try {
      await this.ensureStorage();
      const { link, code, expiresAt } = await PeerLink.createInvite(
        buildRtcConfiguration(this.snapshot.settings),
        this.linkEvents(generation),
        TRANSFER.bufferLowWaterBytes,
      );
      if (generation !== this.generation) {
        link.close();
        return;
      }
      this.link = link;
      this.set({ phase: 'awaiting-response', inviteCode: code, inviteExpiresAt: expiresAt });
    } catch (error) {
      if (generation === this.generation) this.failSetup(error);
    }
  }

  /** Sender side, step 3. */
  async submitResponse(code: string): Promise<string | null> {
    const link = this.link;
    if (this.snapshot.phase !== 'awaiting-response' || !link) return null;
    try {
      await link.applyResponse(code);
      // On a fast network the channel can open (phase 'verifying') before this
      // line runs; never move the screen back to 'connecting' in that case.
      if (this.link !== link || this.currentPhase() !== 'awaiting-response') return null;
      // The invite has done its job; drop it from the UI and memory.
      this.set({ phase: 'connecting', inviteCode: null, inviteExpiresAt: null });
      return null;
    } catch (error) {
      // A bad paste does not end the attempt; the person can paste again.
      return userMessage(error);
    }
  }

  /** Receiver side, step 2. Returns a user-facing error, or null on success. */
  async joinWithInvite(code: string): Promise<string | null> {
    if (this.snapshot.phase !== 'idle') return null;
    const problem = validateNetworkSettings(this.snapshot.settings);
    if (problem) return problem;
    const generation = ++this.generation;
    this.set({ phase: 'joining', role: 'answerer', connectionMessage: null });
    try {
      await this.ensureStorage();
      const { link, code: responseCode } = await PeerLink.acceptInvite(
        code,
        buildRtcConfiguration(this.snapshot.settings),
        this.linkEvents(generation),
        TRANSFER.bufferLowWaterBytes,
      );
      if (generation !== this.generation) {
        link.close();
        return null;
      }
      this.link = link;
      this.set({ phase: 'awaiting-connection', responseCode });
      return null;
    } catch (error) {
      if (generation !== this.generation) return null;
      this.resetToIdle();
      return userMessage(error);
    }
  }

  /** Abandon the current attempt or connection. */
  cancelConnection(): void {
    this.disconnect({ kind: 'info', text: 'You ended the connection.' }, true);
  }

  confirmSafetyCode(): void {
    this.authenticator?.confirm();
  }

  rejectSafetyCode(): void {
    this.authenticator?.reject();
  }

  dismissMessage(): void {
    this.set({ connectionMessage: null });
  }

  private linkEvents(generation: number) {
    const current = () => generation === this.generation;
    return {
      onOpen: () => {
        if (current()) this.onChannelOpen();
      },
      onText: (text: string) => {
        if (current()) this.receive(generation, () => this.onText(text));
      },
      onBinary: (buffer: ArrayBuffer) => {
        if (current()) this.receive(generation, () => this.onSealed(buffer));
      },
      onDrain: () => {
        if (current()) this.manager?.notifyDrain();
      },
      onUnstable: (unstable: boolean) => {
        if (current()) this.set({ unstable });
      },
      onClosed: (error: AppError | null) => {
        if (!current()) return;
        this.disconnect(error ? { kind: 'error', text: error.message } : { kind: 'info', text: 'The connection was closed.' }, false);
      },
    };
  }

  private onChannelOpen(): void {
    const link = this.link;
    if (!link) return;
    this.limiter = new MessageRateLimiter();
    const authenticator = new Authenticator({
      role: link.role,
      session: link.session,
      offererFingerprints: link.offererFingerprints,
      answererFingerprints: link.answererFingerprints,
      send: (message) => this.sendPlain(message),
      onState: (state) => this.onAuthState(state, authenticator),
    });
    this.authenticator = authenticator;
    // The codes are spent; remove them from memory and the screen.
    this.set({ phase: 'verifying', inviteCode: null, inviteExpiresAt: null, responseCode: null, auth: authenticator.current });
    this.authTimer = setTimeout(() => {
      if (this.authenticator === authenticator && authenticator.current.phase === 'exchanging') {
        this.protocolFailure(new AppError('auth-failed', 'The security check did not finish in time. The connection was closed.'));
      }
    }, AUTH.handshakeTimeoutMs);
    authenticator.start().catch((error: unknown) => this.protocolFailure(error));
    this.startStatsPolling();
  }

  private onAuthState(state: AuthState, authenticator: Authenticator): void {
    if (this.authenticator !== authenticator) return;
    if (state.phase === 'failed') {
      this.set({ auth: state });
      this.disconnect({ kind: 'error', text: state.error.message }, false);
      return;
    }
    if (state.phase !== 'exchanging' && this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    if (state.phase === 'authenticated' && !this.manager) {
      const link = this.link;
      const storage = this.storage;
      const keys = authenticator.sessionKeys;
      if (!link || !storage || !keys) {
        this.protocolFailure(new AppError('internal', 'The secure channel could not be set up. The connection was closed.'));
        return;
      }
      // From here on every message in both directions is sealed with the session keys.
      this.channel = new SecureChannel(keys.send, keys.receive);
      authenticator.destroy();
      this.manager = new TransferManager(
        {
          sendControl: (message) => this.sendSealed(MESSAGE_KIND.control, utf8(serializeControlMessage(message))),
          sendBinary: (frame) => this.sendSealed(MESSAGE_KIND.frame, frame),
          bufferedAmount: () => link.bufferedAmount + this.pendingOutBytes,
          maxMessageBytes: link.maxMessageBytes - SEAL_OVERHEAD_BYTES,
        },
        storage,
        {
          onChange: () => this.syncTransfers(),
          onReceived: (file) => this.set({ received: [file, ...this.snapshot.received] }),
          onFatal: (error) => this.protocolFailure(error),
        },
      );
      this.set({ phase: 'connected', auth: state });
      return;
    }
    this.set({ auth: state });
  }

  /** Queue an incoming message so that messages are handled one at a time, in order. */
  private receive(generation: number, handler: () => Promise<void> | void): void {
    this.inbound = this.inbound
      .then(async () => {
        if (generation === this.generation) await handler();
      })
      .catch((error: unknown) => {
        if (generation === this.generation) this.protocolFailure(error);
      });
  }

  /** Plain (DTLS-only) text: the safety-code exchange before authentication, and “bye”. */
  private async onText(text: string): Promise<void> {
    this.limiter.check();
    const message = parseControlMessage(text);

    if (message.t === 'bye') {
      this.disconnect({ kind: 'info', text: 'The other person ended the connection.' }, false);
      return;
    }
    if (this.channel) {
      throw new AppError('protocol-violation', 'The other device sent an unencrypted message after the safety check. The connection was closed.');
    }
    if (!message.t.startsWith('auth-') || !this.authenticator) {
      throw new AppError('protocol-violation', 'The other device tried to transfer files before the safety check. The connection was closed.');
    }
    await this.authenticator.handle(message);
  }

  /** Sealed binary message: allowed only after authentication. */
  private async onSealed(buffer: ArrayBuffer): Promise<void> {
    const channel = this.channel;
    const manager = this.manager;
    if (!channel || !manager) {
      throw new AppError('protocol-violation', 'The other device sent file data before the safety check. The connection was closed.');
    }
    if (buffer.byteLength > MAX_SEALED_MESSAGE_BYTES) {
      throw new AppError('protocol-violation', 'The other device sent a message that is too large. The connection was closed.');
    }
    const { kind, data } = await channel.open(buffer);
    if (kind === MESSAGE_KIND.frame) {
      manager.handleBinary(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      return;
    }
    this.limiter.check();
    const message = parseControlMessage(new TextDecoder('utf-8', { fatal: true }).decode(data));
    if (message.t === 'bye') {
      this.disconnect({ kind: 'info', text: 'The other person ended the connection.' }, false);
      return;
    }
    if (!message.t.startsWith('file-')) {
      throw new AppError('protocol-violation', 'The other device sent an unexpected message. The connection was closed.');
    }
    manager.handleControl(message);
  }

  private sendPlain(message: ControlMessage): void {
    this.link?.sendText(serializeControlMessage(message));
  }

  /**
   * Seal and send. Encryption runs in parallel, but messages are handed to the
   * DataChannel strictly in the order they were sealed (the nonce counter
   * depends on it).
   */
  private sendSealed(kind: MessageKind, data: Uint8Array): void {
    const channel = this.channel;
    const link = this.link;
    if (!channel || !link) throw new AppError('disconnected', 'The connection was lost.');
    const generation = this.generation;
    const size = data.byteLength;
    const sealed = channel.seal(kind, data);
    this.pendingOutBytes += size;
    this.outbound = this.outbound
      .then(async () => {
        const message = await sealed;
        if (generation !== this.generation) return;
        this.pendingOutBytes -= size;
        link.sendBinary(message);
        if (this.pendingOutBytes === 0 && link.bufferedAmount <= TRANSFER.bufferLowWaterBytes) this.manager?.notifyDrain();
      })
      .catch((error: unknown) => {
        if (generation === this.generation) this.protocolFailure(error);
      });
  }

  private protocolFailure(error: unknown): void {
    if (error instanceof AppError && error.cause) console.warn('Connection closed:', error.cause);
    this.disconnect({ kind: 'error', text: userMessage(error) }, true);
  }

  private failSetup(error: unknown): void {
    this.link?.close();
    this.link = null;
    this.resetToIdle({ kind: 'error', text: userMessage(error) });
  }

  /**
   * Tear down the connection and every resource tied to it. Signaling codes,
   * nonces and the safety code are dropped. Received files stay available.
   */
  private disconnect(message: Snapshot['connectionMessage'], notifyPeer: boolean): void {
    this.generation++;
    const link = this.link;
    this.link = null;
    if (link) {
      if (notifyPeer && link.isOpen) {
        try {
          link.sendText(serializeControlMessage({ t: 'bye' }));
        } catch {
          /* closing anyway */
        }
      }
      link.close();
    }
    if (this.manager) {
      this.manager.dispose('The connection was lost before the transfer finished.');
      this.pastTransfers = this.allTransfers();
      this.manager = null;
    }
    this.authenticator?.destroy();
    this.authenticator = null;
    // Forget the session keys. Anything still queued is dropped by the generation check.
    this.channel?.destroy();
    this.channel = null;
    this.inbound = Promise.resolve();
    this.outbound = Promise.resolve();
    this.pendingOutBytes = 0;
    this.resetToIdle(message);
  }

  private resetToIdle(message: Snapshot['connectionMessage'] = null): void {
    if (this.authTimer) clearTimeout(this.authTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.authTimer = null;
    this.statsTimer = null;
    this.set({
      phase: 'idle',
      role: null,
      inviteCode: null,
      inviteExpiresAt: null,
      responseCode: null,
      auth: null,
      unstable: false,
      route: null,
      connectionMessage: message,
      transfers: this.allTransfers(),
    });
  }

  private startStatsPolling(): void {
    const poll = async () => {
      const report = await this.link?.stats();
      if (report) this.set({ route: readRouteInfo(report) }, false);
    };
    void poll();
    this.statsTimer = setInterval(() => void poll(), 3000);
  }

  // ───────────── files ─────────────

  addFiles(files: readonly File[]): void {
    const room = TRANSFER.maxQueuedFiles - this.snapshot.queue.length;
    const accepted = files.slice(0, Math.max(0, room)).map((file) => ({ id: randomId(), file }));
    const skipped = files.length - accepted.length;
    this.set({
      queue: [...this.snapshot.queue, ...accepted],
      queueMessage: skipped > 0 ? `${skipped} file${skipped === 1 ? ' was' : 's were'} not added: the queue holds at most ${TRANSFER.maxQueuedFiles} files.` : null,
    });
  }

  removeQueued(id: string): void {
    this.set({ queue: this.snapshot.queue.filter((item) => item.id !== id), queueMessage: null });
  }

  clearQueue(): void {
    this.set({ queue: [], queueMessage: null });
  }

  sendQueued(): void {
    if (this.snapshot.phase !== 'connected' || !this.manager || this.snapshot.queue.length === 0) return;
    this.manager.enqueue(this.snapshot.queue.map((item) => item.file));
    this.set({ queue: [], queueMessage: null });
  }

  cancelTransfer(id: string): void {
    this.manager?.cancel(id);
  }

  clearFinishedTransfers(): void {
    this.pastTransfers = [];
    // Finished transfers of the live connection stay inside the manager; hide them by id.
    this.hiddenTransfers = new Set(this.allTransfers(true).filter((t) => FINAL_STATUSES.has(t.status)).map((t) => t.id));
    this.syncTransfers(true);
  }

  private hiddenTransfers = new Set<string>();

  /** Make a received file available as a download with a safe name. */
  downloadReceived(id: string): void {
    const file = this.snapshot.received.find((item) => item.id === id);
    if (!file) return;
    // Always download as opaque bytes: never let the browser render received content.
    const url = URL.createObjectURL(new Blob([file.blob], { type: 'application/octet-stream' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // Give the browser time to start the download before releasing the URL.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  removeReceived(id: string): void {
    this.set({ received: this.snapshot.received.filter((item) => item.id !== id) });
    void this.storage?.remove(id);
  }

  private allTransfers(includeHidden = false): TransferView[] {
    const live = this.manager?.views() ?? [];
    const all = [...this.pastTransfers, ...live];
    return includeHidden ? all : all.filter((t) => !this.hiddenTransfers.has(t.id));
  }

  private syncTransfers(immediate = false): void {
    this.set({ transfers: this.allTransfers() }, immediate);
  }
}

/** Largest sealed message accepted: the 256 KiB DataChannel cap plus sealing overhead. */
const MAX_SEALED_MESSAGE_BYTES = 256 * 1024 + SEAL_OVERHEAD_BYTES;

function isSupportedBrowser(): boolean {
  return (
    typeof RTCPeerConnection === 'function' &&
    typeof RTCPeerConnection.generateCertificate === 'function' &&
    typeof crypto !== 'undefined' &&
    typeof crypto.subtle !== 'undefined' &&
    typeof CompressionStream === 'function' &&
    typeof DecompressionStream === 'function' &&
    window.isSecureContext
  );
}
