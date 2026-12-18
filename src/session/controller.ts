import { AUTH, TRANSFER } from '../config';
import { Authenticator, type AuthState } from '../auth/authenticator';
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
      if (this.link !== link) return null;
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
        if (current()) this.onText(text);
      },
      onBinary: (buffer: ArrayBuffer) => {
        if (!current()) return;
        if (!this.manager || !this.authenticator?.isAuthenticated) {
          this.protocolFailure(new AppError('protocol-violation', 'The other device sent file data before the safety check. The connection was closed.'));
          return;
        }
        this.manager.handleBinary(buffer);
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
      send: (message) => this.send(message),
      onState: (state) => this.onAuthState(state),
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

  private onAuthState(state: AuthState): void {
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
      if (!link || !storage) return;
      this.manager = new TransferManager(
        {
          sendControl: (message) => this.send(message),
          sendBinary: (frame) => link.sendBinary(frame),
          bufferedAmount: () => link.bufferedAmount,
          maxMessageBytes: link.maxMessageBytes,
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

  private onText(text: string): void {
    let message: ControlMessage;
    try {
      this.limiter.check();
      message = parseControlMessage(text);
    } catch (error) {
      this.protocolFailure(error);
      return;
    }

    if (message.t === 'bye') {
      this.disconnect({ kind: 'info', text: 'The other person ended the connection.' }, false);
      return;
    }
    if (message.t.startsWith('auth-')) {
      this.authenticator?.handle(message).catch((error: unknown) => this.protocolFailure(error));
      return;
    }
    // Everything else is file transfer, which requires completed authentication.
    if (!this.manager || !this.authenticator?.isAuthenticated) {
      this.protocolFailure(new AppError('protocol-violation', 'The other device tried to transfer files before the safety check. The connection was closed.'));
      return;
    }
    this.manager.handleControl(message);
  }

  private send(message: ControlMessage): void {
    this.link?.sendText(serializeControlMessage(message));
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
    this.authenticator = null;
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
