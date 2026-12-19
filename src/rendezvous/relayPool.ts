import { schnorr } from '@noble/curves/secp256k1.js';
import { RENDEZVOUS } from '../config';
import { toHex, utf8 } from '../lib/bytes';

/**
 * Carries opaque meeting messages through public Nostr relays (NIP-01).
 *
 * - Every message is published to every reachable relay, so one relay being
 *   down or blocked doesn't matter.
 * - Each message is signed with a brand-new throwaway key (relays require a
 *   signature), so messages can't be linked to a person or to each other.
 * - Events use an ephemeral kind and an expiration tag, asking relays not to
 *   keep them. Some relays still keep them for minutes; the content is
 *   encrypted (see crypto.ts) and useless once the code expires.
 */
export interface MeetingTransport {
  publish(content: string): void;
  /** Called with each new message content seen on the meeting topic (duplicates removed). */
  onMessage: ((content: string) => void) | null;
  close(): void;
}

export interface RelayStatus {
  readonly connected: number;
  readonly failed: number;
  readonly total: number;
}

const MAX_EVENT_CONTENT = 64 * 1024;
const MAX_FRAME_CHARS = 256 * 1024;

export class NostrRelayPool implements MeetingTransport {
  onMessage: ((content: string) => void) | null = null;
  private readonly sockets = new Map<string, WebSocket>();
  private readonly open = new Set<string>();
  /** Relays that could not be reached even once. They are still retried. */
  private readonly failed = new Set<string>();
  private readonly everOpen = new Set<string>();
  private readonly retries = new Map<string, number>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly seen = new Set<string>();
  private closed = false;
  private readonly subscriptionId = toHex(crypto.getRandomValues(new Uint8Array(8)));

  constructor(
    private readonly topic: string,
    private readonly onStatus: (status: RelayStatus) => void,
    private readonly relays: readonly string[] = RENDEZVOUS.relays,
  ) {}

  start(): void {
    for (const url of this.relays) this.connect(url);
    this.report();
  }

  private connect(url: string): void {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.markFailed(url);
      return;
    }
    this.sockets.set(url, socket);
    socket.addEventListener('open', () => {
      if (this.closed) return;
      this.open.add(url);
      this.everOpen.add(url);
      this.failed.delete(url);
      this.retries.set(url, 0);
      const since = Math.floor(Date.now() / 1000) - 120;
      socket.send(JSON.stringify(['REQ', this.subscriptionId, { kinds: [RENDEZVOUS.eventKind], '#x': [this.topic], since }]));
      this.report();
    });
    socket.addEventListener('message', (event: MessageEvent<unknown>) => this.onFrame(event.data));
    let gone = false;
    const lost = () => {
      if (this.closed || gone) return;
      gone = true;
      this.open.delete(url);
      if (this.sockets.get(url) === socket) this.sockets.delete(url);
      if (!this.everOpen.has(url)) this.failed.add(url);
      this.report();
      this.scheduleReconnect(url);
    };
    socket.addEventListener('error', lost);
    socket.addEventListener('close', lost);
  }

  private markFailed(url: string): void {
    this.failed.add(url);
    this.report();
  }

  /**
   * Public relays drop idle connections now and then, and a code may wait for
   * up to 10 minutes. Reconnect with a growing pause (2 s, 4 s … 30 s).
   */
  private scheduleReconnect(url: string): void {
    const attempt = (this.retries.get(url) ?? 0) + 1;
    this.retries.set(url, attempt);
    const delay = Math.min(30_000, 1000 * 2 ** attempt);
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      if (!this.closed) this.connect(url);
    }, delay);
    this.retryTimers.add(timer);
  }

  private report(): void {
    if (this.closed) return;
    this.onStatus({ connected: this.open.size, failed: this.failed.size, total: this.relays.length });
  }

  /** Strictly checks a relay frame; anything unexpected is ignored. */
  private onFrame(data: unknown): void {
    if (this.closed || typeof data !== 'string' || data.length > MAX_FRAME_CHARS) return;
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (!Array.isArray(frame) || frame[0] !== 'EVENT' || frame[1] !== this.subscriptionId) return;
    const event = frame[2] as Record<string, unknown> | null;
    if (typeof event !== 'object' || event === null) return;
    const { id, kind, tags, content } = event;
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id) || kind !== RENDEZVOUS.eventKind) return;
    if (typeof content !== 'string' || content.length > MAX_EVENT_CONTENT) return;
    if (!Array.isArray(tags) || !tags.some((t) => Array.isArray(t) && t[0] === 'x' && t[1] === this.topic)) return;
    if (this.seen.has(id)) return;
    if (this.seen.size > 2000) this.seen.clear();
    this.seen.add(id);
    this.onMessage?.(content);
  }

  publish(content: string): void {
    if (this.closed) return;
    void signEvent(this.topic, content).then((event) => {
      if (this.closed) return;
      this.seen.add(event.id); // don't hand our own message back to ourselves
      const frame = JSON.stringify(['EVENT', event]);
      for (const url of this.open) {
        try {
          this.sockets.get(url)?.send(frame);
        } catch {
          /* relay went away */
        }
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    for (const [url, socket] of this.sockets) {
      try {
        if (this.open.has(url)) socket.send(JSON.stringify(['CLOSE', this.subscriptionId]));
        socket.close();
      } catch {
        /* already closed */
      }
    }
    this.sockets.clear();
    this.onMessage = null;
  }
}

interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

/** NIP-01 event signed with a fresh one-time key (BIP-340 Schnorr). */
export async function signEvent(topic: string, content: string): Promise<NostrEvent> {
  const secret = schnorr.utils.randomSecretKey();
  const pubkey = toHex(schnorr.getPublicKey(secret));
  const created_at = Math.floor(Date.now() / 1000);
  const expiration = created_at + Math.ceil(RENDEZVOUS.codeLifetimeMs / 1000);
  const tags = [
    ['x', topic],
    ['expiration', String(expiration)],
  ];
  const serial = JSON.stringify([0, pubkey, created_at, RENDEZVOUS.eventKind, tags, content]);
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(serial)));
  const sig = toHex(schnorr.sign(id, secret));
  secret.fill(0);
  return { id: toHex(id), pubkey, created_at, kind: RENDEZVOUS.eventKind, tags, content, sig };
}
