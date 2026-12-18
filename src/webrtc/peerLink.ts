import { SIGNALING } from '../config';
import { AppError } from '../lib/errors';
import { randomId } from '../lib/random';
import { decodeSignal, encodeSignal } from '../signaling/codec';
import { extractFingerprints } from '../signaling/sdp';

export type Role = 'offerer' | 'answerer';

export interface PeerLinkEvents {
  /** The DataChannel is open: the encrypted DTLS connection is up (not yet authenticated). */
  onOpen(): void;
  onText(text: string): void;
  onBinary(buffer: ArrayBuffer): void;
  /** The DataChannel buffer fell below the low-water mark. */
  onDrain(): void;
  /** ICE reported a temporary loss of connectivity (true) or recovery (false). */
  onUnstable(unstable: boolean): void;
  /** The link is gone for good. Called once. */
  onClosed(error: AppError | null): void;
}

/**
 * One RTCPeerConnection with one DataChannel, set up through manual
 * (copy-and-paste) signaling.
 *
 * Signaling, connection and data transfer are separate stages:
 *   1. Signaling — the invite and response codes carry SDP between the two people.
 *   2. Connection — ICE finds a network path and DTLS encrypts it.
 *   3. Data — control messages and file chunks flow over the DataChannel.
 */
export class PeerLink {
  private readonly pc: RTCPeerConnection;
  private readonly channel: RTCDataChannel;
  private closed = false;
  private opened = false;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private unstableTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * DTLS fingerprints taken from the exact SDP in our own code and in the
   * validated code we received. Never read back from the RTCPeerConnection:
   * on a fast network the channel can open before the browser has updated
   * pc.remoteDescription, which once gave an empty list.
   */
  private localFingerprints: readonly string[] = [];
  private remoteFingerprints: readonly string[] = [];

  private constructor(
    readonly role: Role,
    readonly session: string,
    config: RTCConfiguration,
    certificate: RTCCertificate,
    private readonly events: PeerLinkEvents,
    bufferLowWater: number,
  ) {
    this.pc = new RTCPeerConnection({ ...config, certificates: [certificate] });
    // Negotiated channel: both sides create it with the same id, so no extra
    // in-band "open" handshake is needed and no other channel is ever accepted.
    this.channel = this.pc.createDataChannel('p2p-drive', { negotiated: true, id: 0, ordered: true });
    this.channel.binaryType = 'arraybuffer';
    this.channel.bufferedAmountLowThreshold = bufferLowWater;

    this.channel.addEventListener('open', () => {
      if (this.closed) return;
      this.opened = true;
      this.clearConnectTimer();
      this.events.onOpen();
    });
    this.channel.addEventListener('close', () => {
      this.shutdown(
        this.opened ? new AppError('disconnected', 'The connection was closed.') : new AppError('connection-failed', 'The connection could not be opened.'),
      );
    });
    this.channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (this.closed) return;
      if (typeof event.data === 'string') this.events.onText(event.data);
      else if (event.data instanceof ArrayBuffer) this.events.onBinary(event.data);
    });
    this.channel.addEventListener('bufferedamountlow', () => this.events.onDrain());

    // Any other DataChannel the peer tries to open is refused.
    this.pc.addEventListener('datachannel', (event) => event.channel.close());
    this.pc.addEventListener('connectionstatechange', () => this.onConnectionState());
  }

  /** Step 1 (sender side): create the connection and the invite code. */
  static async createInvite(config: RTCConfiguration, events: PeerLinkEvents, bufferLowWater: number): Promise<{ link: PeerLink; code: string; expiresAt: number }> {
    const certificate = await createCertificate();
    // 256-bit random session id; the response must echo it.
    const session = randomId(32);
    const link = new PeerLink('offerer', session, config, certificate, events, bufferLowWater);
    try {
      await link.pc.setLocalDescription(await link.pc.createOffer());
      const sdp = await link.gatheredLocalSdp();
      link.localFingerprints = extractFingerprints(sdp);
      const created = Date.now();
      const code = await encodeSignal({ v: 1, kind: 'invite', session, created, sdp });
      // The invite is valid until it expires; after that only a new invite works.
      link.armConnectTimer(SIGNALING.inviteLifetimeMs, 'expired-code', 'The invite expired before a response was entered. Create a new invite.');
      return { link, code, expiresAt: created + SIGNALING.inviteLifetimeMs };
    } catch (error) {
      link.close();
      throw error;
    }
  }

  /** Step 2 (receiver side): validate an invite code and create the response code. */
  static async acceptInvite(inviteCode: string, config: RTCConfiguration, events: PeerLinkEvents, bufferLowWater: number): Promise<{ link: PeerLink; code: string }> {
    const invite = await decodeSignal(inviteCode, { expectedKind: 'invite' });
    const certificate = await createCertificate();
    const link = new PeerLink('answerer', invite.session, config, certificate, events, bufferLowWater);
    link.remoteFingerprints = extractFingerprints(invite.sdp);
    try {
      await link.pc.setRemoteDescription({ type: 'offer', sdp: invite.sdp });
      await link.pc.setLocalDescription(await link.pc.createAnswer());
      const sdp = await link.gatheredLocalSdp();
      link.localFingerprints = extractFingerprints(sdp);
      const code = await encodeSignal({ v: 1, kind: 'response', session: invite.session, created: Date.now(), sdp });
      // The other person still has to paste the response; allow the invite lifetime for that.
      link.armConnectTimer(SIGNALING.inviteLifetimeMs, 'connection-timeout', 'The other device did not connect in time. Start again with a new invite.');
      return { link, code };
    } catch (error) {
      link.close();
      if (error instanceof AppError) throw error;
      throw new AppError('invalid-code', 'This invite could not be used. Ask for a new invite code.', { cause: error });
    }
  }

  /** Step 3 (sender side): apply the response code. */
  async applyResponse(responseCode: string): Promise<void> {
    if (this.role !== 'offerer' || this.closed) throw new AppError('internal', 'This connection cannot accept a response.');
    if (this.pc.signalingState !== 'have-local-offer') {
      throw new AppError('invalid-code', 'A response was already used for this invite. Create a new invite to connect again.');
    }
    const response = await decodeSignal(responseCode, { expectedKind: 'response', expectedSession: this.session });
    this.remoteFingerprints = extractFingerprints(response.sdp);
    try {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: response.sdp });
    } catch (error) {
      throw new AppError('invalid-code', 'This response code could not be used. Ask the other person to copy it again.', { cause: error });
    }
    this.armConnectTimer(SIGNALING.connectTimeoutMs, 'connection-timeout', connectHint());
  }

  get offererFingerprints(): string[] {
    return [...(this.role === 'offerer' ? this.localFingerprints : this.remoteFingerprints)];
  }

  get answererFingerprints(): string[] {
    return [...(this.role === 'answerer' ? this.localFingerprints : this.remoteFingerprints)];
  }

  get isOpen(): boolean {
    return !this.closed && this.channel.readyState === 'open';
  }

  get bufferedAmount(): number {
    return this.channel.bufferedAmount;
  }

  /** Largest message the peer accepts (SCTP max-message-size), capped at 256 KiB. */
  get maxMessageBytes(): number {
    const reported = this.pc.sctp?.maxMessageSize;
    if (reported === undefined || !Number.isFinite(reported) || reported <= 0) return 64 * 1024;
    return Math.min(reported, 256 * 1024);
  }

  sendText(text: string): void {
    if (!this.isOpen) throw new AppError('disconnected', 'The connection was lost.');
    this.channel.send(text);
  }

  sendBinary(data: Uint8Array<ArrayBuffer>): void {
    if (!this.isOpen) throw new AppError('disconnected', 'The connection was lost.');
    this.channel.send(data);
  }

  async stats(): Promise<RTCStatsReport | null> {
    if (this.closed) return null;
    try {
      return await this.pc.getStats();
    } catch {
      return null;
    }
  }

  /** Close everything. Safe to call more than once. */
  close(): void {
    this.shutdown(null);
  }

  private shutdown(error: AppError | null): void {
    if (this.closed) return;
    this.closed = true;
    this.clearConnectTimer();
    if (this.unstableTimer) clearTimeout(this.unstableTimer);
    try {
      this.channel.close();
    } catch {
      /* already closed */
    }
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
    this.events.onClosed(error);
  }

  private onConnectionState(): void {
    if (this.closed) return;
    switch (this.pc.connectionState) {
      case 'connected':
        if (this.unstableTimer) {
          clearTimeout(this.unstableTimer);
          this.unstableTimer = null;
          this.events.onUnstable(false);
        }
        return;
      case 'disconnected':
        // Often temporary (Wi-Fi hiccup). Give ICE a chance to recover.
        if (!this.unstableTimer && this.opened) {
          this.events.onUnstable(true);
          this.unstableTimer = setTimeout(() => {
            this.shutdown(new AppError('disconnected', 'The connection to the other device was lost.'));
          }, 15_000);
        }
        return;
      case 'failed':
        this.shutdown(
          this.opened
            ? new AppError('disconnected', 'The connection to the other device was lost.')
            : new AppError('connection-failed', connectHint()),
        );
        return;
      case 'closed':
        this.shutdown(null);
        return;
      default:
        return;
    }
  }

  /** Wait for ICE candidate gathering so the code contains every candidate (no trickle ICE). */
  private async gatheredLocalSdp(): Promise<string> {
    if (this.pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(finish, SIGNALING.iceGatheringTimeoutMs);
        const pc = this.pc;
        function onChange() {
          if (pc.iceGatheringState === 'complete') finish();
        }
        function finish() {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', onChange);
          resolve();
        }
        pc.addEventListener('icegatheringstatechange', onChange);
      });
    }
    const sdp = this.pc.localDescription?.sdp;
    if (!sdp) throw new AppError('ice-gathering', 'The browser could not prepare a connection.');
    if (!/^a=candidate:/m.test(sdp)) {
      throw new AppError(
        'ice-gathering',
        'The browser found no network address to offer. Check that you are online, or set a STUN/TURN server in Network settings.',
      );
    }
    return sdp;
  }

  private armConnectTimer(ms: number, code: 'connection-timeout' | 'expired-code', message: string): void {
    this.clearConnectTimer();
    if (this.opened) return;
    this.connectTimer = setTimeout(() => {
      if (!this.opened) this.shutdown(new AppError(code, message));
    }, ms);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }
}

function connectHint(): string {
  return 'The devices could not reach each other. If they are on different networks, turn on a STUN server (or use a TURN server) in Network settings on both devices, then start again.';
}

/** A fresh DTLS certificate for every connection, so sessions cannot be linked by fingerprint. */
async function createCertificate(): Promise<RTCCertificate> {
  try {
    const algorithm: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' };
    return await RTCPeerConnection.generateCertificate(algorithm);
  } catch (error) {
    throw new AppError('unsupported-browser', 'This browser cannot create a secure WebRTC connection.', { cause: error });
  }
}
