import { AUTH, PRIVACY, RENDEZVOUS, SIGNALING, TRANSFER } from '../config';
import { Authenticator, type AuthState } from '../auth/authenticator';
import { PadSession } from '../pad/padSession';
import { MESSAGE_KIND, SEAL_OVERHEAD_BYTES, SecureChannel, sealTargetFor, sealedWireLength, type MessageKind } from '../auth/secureChannel';
import { utf8 } from '../lib/bytes';
import { AppError, userMessage } from '../lib/errors';
import { randomId } from '../lib/random';
import { MessageRateLimiter, parseControlMessage, serializeControlMessage, type ControlMessage } from '../protocol/messages';
import { FINAL_STATUSES, TransferManager, chunkSizeFor, type ReceivedFile, type TransferView } from '../transfer/manager';
import { openIncomingStorage, storageError, type IncomingStorage, type OpenedFile } from '../transfer/storage';
import { forgetCopiedCode } from '../lib/clipboard';
import {
  buildRtcConfiguration,
  clearSavedSettings,
  loadNetworkSettings,
  saveNetworkSettings,
  validateNetworkSettings,
  wantsBuiltInRelay,
  type NetworkSettings,
} from '../webrtc/iceConfig';
import { PeerLink, type Role } from '../webrtc/peerLink';
import { builtInRelayServers } from '../webrtc/turnService';
import { readRouteInfo, type RouteInfo } from '../webrtc/routeInfo';
import { stripMetadata } from '../privacy/stripMetadata';
import { formatShortCode, generateShortCode, normalizeShortCode } from '../rendezvous/code';
import { deriveMeeting } from '../rendezvous/crypto';
import { MeetingGuest, MeetingHost } from '../rendezvous/meeting';
import { NostrRelayPool, type RelayStatus } from '../rendezvous/relayPool';

/**
 * Connection phases. The UI derives every status label from this, so it can
 * never claim a connection that does not exist yet.
 */
export type Phase =
  | 'idle' // no connection
  | 'creating-invite' // gathering network candidates for the invite
  | 'awaiting-response' // invite shown; waiting for the response code to be pasted
  | 'joining' // processing a pasted invite
  | 'finding' // short code typed; looking for the other device through the meeting points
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
  /** The 8-character code to say to the other person (short-code mode), e.g. "K7M2-9QXA". */
  readonly shortCode: string | null;
  /** Meeting-point (relay) reachability while a short code is in use. */
  readonly relays: RelayStatus | null;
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
  /** Constant-stream cover traffic: requested here, requested by the other side, and actually running. */
  readonly cover: { local: boolean; remote: boolean; active: boolean };
  /** Remove hidden photo information (location, camera, dates) before sending. */
  readonly stripPhotoInfo: boolean;
  /** True while files are being prepared (cleaned) before they are sent. */
  readonly preparing: boolean;
  /** The pad: shared while connected, local otherwise. Text lives in memory only. */
  readonly pad: PadSession;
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
  /** Sealed size of every file frame (real or filler), so they all look the same. */
  private frameTarget = 0;
  /** Constant-stream mode: messages waiting for their slot, and the slot timer. */
  private shaped: { kind: MessageKind; data: Uint8Array }[] = [];
  private shaperTimer: ReturnType<typeof setInterval> | null = null;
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
  /** The short-code exchange through the meeting points, while it runs. */
  private meeting: { stop(): void } | null = null;
  private meetingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.snapshot = {
      phase: 'idle',
      role: null,
      inviteCode: null,
      shortCode: null,
      relays: null,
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
      cover: { local: false, remote: false, active: false },
      stripPhotoInfo: true,
      preparing: false,
      pad: new PadSession(null),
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

  /** ICE settings for a new connection, including the built-in relay when it is set up and wanted. */
  private rtcConfiguration(): Promise<RTCConfiguration> {
    const settings = this.snapshot.settings;
    return Promise.resolve(buildRtcConfiguration(settings, wantsBuiltInRelay(settings) ? builtInRelayServers() : []));
  }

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
        await this.rtcConfiguration(),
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
        await this.rtcConfiguration(),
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

  // ───────────── short codes (meeting points) ─────────────

  /** Host side: make an 8-character code and wait at the meeting points. */
  async createShortCode(): Promise<void> {
    if (this.snapshot.phase !== 'idle') return;
    const problem = validateNetworkSettings(this.snapshot.settings);
    if (problem) {
      this.set({ connectionMessage: { kind: 'error', text: problem } });
      return;
    }
    const generation = ++this.generation;
    const code = generateShortCode();
    this.set({ phase: 'creating-invite', role: 'offerer', connectionMessage: null });
    try {
      await this.ensureStorage();
      const meeting = await deriveMeeting(code);
      if (generation !== this.generation) return;
      const pool = new NostrRelayPool(meeting.topic, (status) => this.onRelayStatus(generation, status));
      let resolveInvite: (invite: string) => void = () => undefined;
      const invite = new Promise<string>((resolve) => (resolveInvite = resolve));
      const host = new MeetingHost(pool, meeting, invite, async (response) => {
        if (generation !== this.generation) return false;
        const error = await this.submitResponse(response);
        return error === null;
      });
      this.meeting = host;
      pool.start();
      this.armMeetingTimer(generation, RENDEZVOUS.relayConnectTimeoutMs, () => this.snapshot.relays?.connected === 0, NO_RELAYS);
      const created = await PeerLink.createInvite(await this.rtcConfiguration(), this.linkEvents(generation), TRANSFER.bufferLowWaterBytes);
      if (generation !== this.generation) {
        created.link.close();
        return;
      }
      this.link = created.link;
      resolveInvite(created.code);
      this.set({
        phase: 'awaiting-response',
        shortCode: formatShortCode(code),
        inviteCode: created.code,
        inviteExpiresAt: Math.min(created.expiresAt, Date.now() + RENDEZVOUS.codeLifetimeMs),
      });
      // Codes work for 10 minutes; after that the meeting place is abandoned.
      this.armMeetingTimer(
        generation,
        Math.min(created.expiresAt - Date.now(), RENDEZVOUS.codeLifetimeMs),
        () => this.snapshot.phase === 'awaiting-response',
        'The code expired before the other person used it. Create a new code.',
      );
    } catch (error) {
      if (generation === this.generation) this.failSetup(error);
    }
  }

  /** Guest side: find the other device with the code they told you. Returns a user-facing error, or null. */
  async joinWithShortCode(input: string): Promise<string | null> {
    if (this.snapshot.phase !== 'idle') return null;
    let code: string;
    try {
      code = normalizeShortCode(input);
    } catch (error) {
      return userMessage(error);
    }
    const problem = validateNetworkSettings(this.snapshot.settings);
    if (problem) return problem;
    const generation = ++this.generation;
    this.set({ phase: 'finding', role: 'answerer', connectionMessage: null, shortCode: formatShortCode(code) });
    try {
      await this.ensureStorage();
      const meeting = await deriveMeeting(code);
      if (generation !== this.generation) return null;
      const pool = new NostrRelayPool(meeting.topic, (status) => this.onRelayStatus(generation, status));
      const guest = new MeetingGuest(
        pool,
        meeting,
        async (invite) => {
          if (generation !== this.generation) throw new AppError('cancelled', 'Cancelled.');
          this.set({ phase: 'joining' });
          const { link, code: response } = await PeerLink.acceptInvite(
            invite,
            await this.rtcConfiguration(),
            this.linkEvents(generation),
            TRANSFER.bufferLowWaterBytes,
          );
          if (generation !== this.generation) {
            link.close();
            throw new AppError('cancelled', 'Cancelled.');
          }
          this.link = link;
          this.set({ phase: 'connecting' });
          this.armMeetingTimer(
            generation,
            SIGNALING.connectTimeoutMs + 15_000,
            () => this.snapshot.phase === 'connecting',
            'The devices found each other but could not connect. If you are on different networks, make sure STUN is on in Network settings on both devices. Very strict networks (some offices, schools and mobile carriers) block direct connections; try another network or a phone hotspot.',
          );
          return response;
        },
        (error) => {
          if (generation !== this.generation || (error instanceof AppError && error.code === 'cancelled')) return;
          this.failSetup(error);
        },
      );
      this.meeting = guest;
      pool.start();
      guest.start();
      this.armMeetingTimer(generation, RENDEZVOUS.relayConnectTimeoutMs, () => this.snapshot.relays?.connected === 0, NO_RELAYS);
      this.armMeetingTimer(
        generation,
        RENDEZVOUS.guestWaitMs,
        () => this.snapshot.phase === 'finding',
        'Nobody answered with this code. Check the code, and make sure the other person pressed “Create code” and still has the page open. Codes work once and expire after 10 minutes.',
      );
      return null;
    } catch (error) {
      if (generation !== this.generation) return null;
      this.resetToIdle();
      return userMessage(error);
    }
  }

  private onRelayStatus(generation: number, status: RelayStatus): void {
    if (generation !== this.generation) return;
    this.set({ relays: status }, false);
    if (status.failed === status.total && this.meeting) {
      this.failSetup(new AppError('connection-failed', NO_RELAYS));
    }
  }

  private armMeetingTimer(generation: number, ms: number, failIf: () => boolean, message: string): void {
    const timer = setTimeout(() => {
      if (generation === this.generation && this.meeting && failIf()) this.failSetup(new AppError('connection-timeout', message));
    }, ms);
    // Several timers may be armed; keep the latest handle so reset clears them via generation checks.
    this.meetingTimer = timer;
  }

  private stopMeeting(): void {
    this.meeting?.stop();
    this.meeting = null;
    if (this.meetingTimer) clearTimeout(this.meetingTimer);
    this.meetingTimer = null;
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
    // The devices found each other; the meeting points are no longer needed.
    this.stopMeeting();
    void forgetCopiedCode();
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
    this.set({ phase: 'verifying', inviteCode: null, shortCode: null, relays: null, inviteExpiresAt: null, responseCode: null, auth: authenticator.current });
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
      const innerMax = link.maxMessageBytes - SEAL_OVERHEAD_BYTES;
      this.frameTarget = sealTargetFor(TRANSFER.frameHeaderBytes + chunkSizeFor(innerMax));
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
      // A fresh, empty shared pad for every connection; the old text is forgotten.
      this.snapshot.pad.destroy();
      const pad = new PadSession((data) => this.sendSealed(MESSAGE_KIND.pad, data));
      this.set({ phase: 'connected', auth: state, pad });
      pad.start();
      // Keys exist now: start steady pacing at once if the route goes through the relay.
      this.updateShaping();
      // Tell the other side whether this side wants the constant stream.
      this.sendSealed(MESSAGE_KIND.control, utf8(serializeControlMessage({ t: 'cover-mode', on: this.snapshot.cover.local })));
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
    if (kind === MESSAGE_KIND.cover) return; // filler: hides sizes and timing, carries nothing
    if (kind === MESSAGE_KIND.pad) {
      const pad = this.snapshot.pad;
      if (!pad.getView().live) {
        throw new AppError('protocol-violation', 'The other device sent unexpected data. The connection was closed.');
      }
      pad.handle(data);
      return;
    }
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
    if (message.t === 'cover-mode') {
      this.set({ cover: { ...this.snapshot.cover, remote: message.on } });
      this.updateShaping();
      return;
    }
    if (!message.t.startsWith('file-')) {
      throw new AppError('protocol-violation', 'The other device sent an unexpected message. The connection was closed.');
    }
    manager.handleControl(message);
  }

  /** Turn the person's constant-stream choice on or off (works while connected). */
  setCoverTraffic(on: boolean): void {
    this.set({ cover: { ...this.snapshot.cover, local: on } });
    if (this.channel && this.manager) {
      try {
        this.sendSealed(MESSAGE_KIND.control, utf8(serializeControlMessage({ t: 'cover-mode', on })));
      } catch {
        /* closing */
      }
    }
    this.updateShaping();
  }

  /**
   * Constant-stream mode runs while either person asks for it. Every slot
   * carries one message of exactly the frame size: the next real message if
   * one is waiting, otherwise filler. Sending and idling look identical.
   */
  /**
   * The shaper sends one same-size message per time slot. It runs for cover
   * traffic (filling empty slots with filler) and, without filler, whenever
   * the connection goes through the relay, which needs a steady pace.
   */
  private updateShaping(): void {
    const cover = this.snapshot.cover.local || this.snapshot.cover.remote;
    const relayed = this.snapshot.route?.kind === 'relay';
    const want = this.channel !== null && (cover || relayed);
    // Cover traffic runs at its own fixed rate (never faster than the relay
    // allows); relay pacing alone runs at the relay's safe rate.
    const rate = cover
      ? relayed
        ? Math.min(PRIVACY.relayBytesPerSecond, PRIVACY.coverBytesPerSecond)
        : PRIVACY.coverBytesPerSecond
      : PRIVACY.relayBytesPerSecond;
    const slotMs = Math.max(20, Math.round((sealedWireLength(0, this.frameTarget) / rate) * 1000));
    this.shaperFiller = cover;
    if (want && this.shaperTimer && this.shaperSlotMs !== slotMs) {
      clearInterval(this.shaperTimer);
      this.shaperTimer = null;
    }
    if (want && !this.shaperTimer) {
      this.shaperSlotMs = slotMs;
      this.shaperTimer = setInterval(() => this.shaperTick(), slotMs);
    } else if (!want && this.shaperTimer) {
      clearInterval(this.shaperTimer);
      this.shaperTimer = null;
      const waiting = this.shaped;
      this.shaped = [];
      for (const item of waiting) {
        this.pendingOutBytes -= item.data.byteLength;
        this.dispatchSealed(item.kind, item.data, this.padTargetFor(item.kind));
      }
    }
    const active = this.shaperTimer !== null && cover;
    if (this.snapshot.cover.active !== active) {
      this.set({ cover: { ...this.snapshot.cover, active } });
    }
  }

  private shaperSlotMs = 0;
  /** Fill empty slots with cover messages (only when cover traffic is on). */
  private shaperFiller = false;

  private shaperTick(): void {
    const link = this.link;
    if (!link || !this.channel) return;
    // If the network is slower than the stream, skip this slot rather than pile up.
    if (link.bufferedAmount > 8 * this.frameTarget) return;
    const next = this.shaped.shift();
    try {
      if (next) {
        this.pendingOutBytes -= next.data.byteLength;
        this.dispatchSealed(next.kind, next.data, this.frameTarget);
      } else if (this.shaperFiller) {
        this.dispatchSealed(MESSAGE_KIND.cover, new Uint8Array(0), this.frameTarget);
      }
    } catch {
      return;
    }
    if (this.shaped.length < 4) this.manager?.notifyDrain();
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
    if (!this.channel || !this.link) throw new AppError('disconnected', 'The connection was lost.');
    if (this.shaperTimer) {
      // Constant-stream mode: wait for the next slot.
      this.shaped.push({ kind, data });
      this.pendingOutBytes += data.byteLength;
      return;
    }
    // Every frame (real or filler) is sealed at the same size; control messages are padded too.
    this.dispatchSealed(kind, data, this.padTargetFor(kind));
  }

  /** File frames and filler all share one size; control and pad messages are padded to 1 KiB steps. */
  private padTargetFor(kind: MessageKind): number {
    return kind === MESSAGE_KIND.frame || kind === MESSAGE_KIND.cover ? this.frameTarget : PRIVACY.controlPadBytes;
  }

  private dispatchSealed(kind: MessageKind, data: Uint8Array, padTo: number): void {
    const channel = this.channel;
    const link = this.link;
    if (!channel || !link) throw new AppError('disconnected', 'The connection was lost.');
    const generation = this.generation;
    const size = data.byteLength;
    const sealed = channel.seal(kind, data, padTo);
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
    if (import.meta.env.DEV && error instanceof AppError && error.cause) console.warn('Connection closed:', error.cause);
    this.disconnect({ kind: 'error', text: userMessage(error) }, true);
  }

  private failSetup(error: unknown): void {
    this.generation++;
    this.stopMeeting();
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
    // The pad's text stays (local only, still editable) until the next connection or Wipe all.
    this.snapshot.pad.detach();
    // Forget the session keys. Anything still queued is dropped by the generation check.
    this.channel?.destroy();
    this.channel = null;
    if (this.shaperTimer) clearInterval(this.shaperTimer);
    this.shaperTimer = null;
    this.shaped = [];
    this.set({ cover: { ...this.snapshot.cover, remote: false, active: false } }, false);
    this.inbound = Promise.resolve();
    this.outbound = Promise.resolve();
    this.pendingOutBytes = 0;
    this.resetToIdle(message);
  }

  private resetToIdle(message: Snapshot['connectionMessage'] = null): void {
    this.stopMeeting();
    if (this.authTimer) clearTimeout(this.authTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.authTimer = null;
    this.statsTimer = null;
    this.set({
      phase: 'idle',
      role: null,
      inviteCode: null,
      shortCode: null,
      relays: null,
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
      if (!report) return;
      const route = readRouteInfo(report);
      const wasRelayed = this.snapshot.route?.kind === 'relay';
      this.set({ route }, false);
      if ((route.kind === 'relay') !== wasRelayed) this.updateShaping();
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

  setStripPhotoInfo(on: boolean): void {
    this.set({ stripPhotoInfo: on });
  }

  async sendQueued(): Promise<void> {
    const manager = this.manager;
    if (this.snapshot.phase !== 'connected' || !manager || this.snapshot.queue.length === 0 || this.snapshot.preparing) return;
    const queue = this.snapshot.queue;
    const strip = this.snapshot.stripPhotoInfo;
    this.set({ queue: [], queueMessage: null, preparing: strip });
    const files: File[] = [];
    const notes: (string | null)[] = [];
    for (const { file } of queue) {
      if (!strip) {
        files.push(file);
        notes.push(null);
        continue;
      }
      const result = await stripMetadata(file);
      files.push(result.file);
      notes.push(
        result.cleaned
          ? 'Hidden photo info removed (location, camera, dates)'
          : result.kind
            ? 'No hidden photo info found'
            : null,
      );
    }
    this.set({ preparing: false });
    // The connection may have closed while files were being prepared.
    if (this.manager !== manager) {
      this.set({ queue: [...queue, ...this.snapshot.queue] });
      return;
    }
    manager.enqueue(files, notes);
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

  /**
   * Decrypt a received file and hand it to the browser as a download with a
   * safe name. The decrypted copy is deleted again a minute later.
   */
  async downloadReceived(id: string): Promise<void> {
    const file = this.snapshot.received.find((item) => item.id === id);
    if (!file) return;
    let opened: OpenedFile;
    try {
      opened = await file.stored.open();
    } catch (error) {
      this.set({ connectionMessage: { kind: 'error', text: userMessage(storageError(error)) } });
      return;
    }
    // Always download as opaque bytes: never let the browser render received content.
    const url = URL.createObjectURL(new Blob([opened.blob], { type: 'application/octet-stream' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // Give the browser time to start the download before releasing the URL
    // and deleting the decrypted copy.
    const release = () => {
      URL.revokeObjectURL(url);
      opened.release();
      this.openedCopies.delete(release);
    };
    this.openedCopies.add(release);
    setTimeout(release, 60_000);
  }

  private readonly openedCopies = new Set<() => void>();

  /**
   * Panic button: end the connection, destroy every key, delete every
   * received and queued file and all app data in this browser, clear a copied
   * code from the clipboard, then reload to a blank page.
   */
  async panic(): Promise<void> {
    this.disconnect(null, true);
    for (const release of [...this.openedCopies]) release();
    this.pastTransfers = [];
    this.hiddenTransfers.clear();
    this.snapshot.pad.destroy();
    this.set({ received: [], queue: [], transfers: [], connectionMessage: null, pad: new PadSession(null) });
    clearSavedSettings();
    await Promise.allSettled([this.storage?.dispose() ?? Promise.resolve(), forgetCopiedCode()]);
    this.storage = null;
    this.storageReady = null;
    location.replace(location.pathname + location.search);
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

const NO_RELAYS =
  'Could not reach any meeting point. This network may block them. Try another network or your phone’s hotspot, or use “long codes” instead.';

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
