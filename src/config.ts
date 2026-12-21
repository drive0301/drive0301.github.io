/**
 * Central configuration. Every limit that protects memory, disk or the
 * protocol lives here so it can be reviewed in one place.
 */

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

export const APP_NAME = 'Git IO';

/** Version tag carried in every signaling code and protocol hello. */
export const PROTOCOL_VERSION = 1;

export const SIGNALING = {
  /** Prefix that identifies an invite/response code produced by this app. */
  codePrefix: 'P2PD1.',
  /** Hard cap on a pasted code before any decoding happens. */
  maxCodeChars: 32 * KiB,
  /** Cap on the decompressed JSON, so a crafted code cannot inflate into a memory bomb. */
  maxDecodedBytes: 64 * KiB,
  /** Cap on an SDP blob inside a code. */
  maxSdpChars: 48 * KiB,
  /** An invite must be answered within this time. */
  inviteLifetimeMs: 15 * 60 * 1000,
  /** Tolerated clock difference between the two devices. */
  clockSkewMs: 5 * 60 * 1000,
  /** Give up waiting for ICE candidate gathering after this long. */
  iceGatheringTimeoutMs: 10_000,
  /** Give up if the peer connection does not come up after the response is applied. */
  connectTimeoutMs: 45_000,
} as const;

export const AUTH = {
  /** Number of decimal digits in the safety code both people compare. */
  safetyCodeDigits: 8,
  /** The automatic commit/nonce exchange must finish within this time. */
  handshakeTimeoutMs: 20_000,
} as const;

export const TRANSFER = {
  /** Preferred chunk payload size. Reduced automatically if the peer allows less. */
  chunkBytes: 64 * KiB,
  /** Never use chunks smaller than this, even if the peer reports a tiny max-message-size. */
  minChunkBytes: 16 * KiB,
  /** Binary frame header size (see src/protocol/frames.ts). */
  frameHeaderBytes: 8,
  /** Maximum chunks in flight that the receiver has not yet written and acknowledged. */
  windowChunks: 64,
  /** The receiver acknowledges after this many chunks are safely written. */
  ackEveryChunks: 16,
  /** Pause sending while the DataChannel buffer is above this. */
  bufferHighWaterBytes: 4 * MiB,
  /** Resume sending once the buffer drains below this. */
  bufferLowWaterBytes: 1 * MiB,
  /** Largest single file accepted when it can be streamed to the browser's private disk storage. */
  maxFileBytesDisk: 16 * GiB,
  /** Largest single file accepted when the browser can only hold received data in memory. */
  maxFileBytesMemory: 512 * MiB,
  /** Maximum files waiting in the send queue. */
  maxQueuedFiles: 200,
  /** Maximum files received in one session (protects the tab from floods). */
  maxReceivedFilesPerSession: 1000,
  /** Free space that must remain after an incoming file is stored. */
  storageSafetyMarginBytes: 64 * MiB,
  /** Fail a transfer if no progress is seen for this long. */
  stallTimeoutMs: 60_000,
  /** Maximum stored length of a file name. */
  maxFileNameChars: 200,
  /** Maximum length of a MIME type string. */
  maxMimeChars: 127,
} as const;

/**
 * Short codes: two browsers meet through public Nostr relays (approved by the
 * owner). Only encrypted, padded meeting messages pass through them; files
 * never do. The relay list is set at build time (vite.config.ts).
 */
export const RENDEZVOUS = {
  relays: __RELAYS__,
  /** Ephemeral Nostr event kind (20000–29999): relays forward it and are not asked to keep it. */
  eventKind: 21059,
  /** A short code works for this long, and for one connection. */
  codeLifetimeMs: 10 * 60 * 1000,
  /** How long the person who typed a code waits for the other device to answer. */
  guestWaitMs: 90_000,
  /** Give up if no relay at all can be reached within this time. */
  relayConnectTimeoutMs: 12_000,
  /** The person typing the code repeats "I'm here" this often until the invite arrives. */
  joinRepeatMs: 2_500,
  /** The answer is repeated this often until the connection opens. */
  answerRepeatMs: 3_000,
  /** PBKDF2 iterations for turning the code into the meeting key. */
  pbkdf2Iterations: 300_000,
} as const;

export const PRIVACY = {
  /** Control messages are padded to a multiple of this, hiding file-name lengths. */
  controlPadBytes: 1 * KiB,
  /**
   * Constant-stream mode: one fixed-size sealed message leaves at a fixed
   * rhythm (real data, or filler when idle), so an observer can't tell when
   * files are sent. This is the stream's speed, which is also the transfer
   * speed limit while the mode is on (512 KiB/s is about 1.8 GB per hour).
   */
  coverBytesPerSecond: 512 * KiB,
  /**
   * Steady sending pace when the connection goes through the free relay
   * (ExpressTURN). The relay drops bursts, after which the data channel almost
   * stops for a minute or more. In tests on 2026-12-20 a steady 1200 KiB/s
   * went through smoothly and 2400 KiB/s stalled, so this stays below that.
   */
  relayBytesPerSecond: 1000 * KiB,
} as const;

/**
 * Shared pad: a live text editor for the two connected people. The text goes
 * only through the encrypted connection and is never saved anywhere.
 */
export const PAD = {
  /** Most characters the pad holds (Rustpad allows 256 KiB). */
  maxChars: 1_000_000,
  /** The other side may go past maxChars by this much (two people typing at once). */
  remoteSlackChars: 1_000_000,
  /** Local typing is collected and sent at most this often, which also blurs keystroke timing. */
  flushMs: 150,
  /** Largest piece of one pad message; bigger updates are split. */
  fragmentBytes: 16 * KiB,
  /** Largest update accepted from the other side once reassembled. */
  maxUpdateBytes: 8 * 1024 * KiB,
  /** Most pad data accepted from the other side in one connection. */
  maxSessionBytes: 256 * 1024 * KiB,
  /** Most pad messages per second accepted from the other side. */
  maxMessagesPerSecond: 200,
} as const;

/** A copied code is wiped from the clipboard after this long (best effort). */
export const CLIPBOARD_FORGET_MS = 60_000;

export const PROTOCOL = {
  /** Largest JSON control message accepted from a peer. */
  maxControlMessageChars: 8 * KiB,
  /** Maximum control messages per second before the peer is disconnected. */
  maxControlMessagesPerSecond: 200,
} as const;

/**
 * Public STUN server, ON by default so devices on different networks (and
 * in different countries) can reach each other. It learns the public IP
 * address of each browser that asks it, but never sees files or codes.
 * People can turn it off in Network settings.
 */
export const PUBLIC_STUN_SERVER = {
  label: 'Google public STUN',
  url: 'stun:stun.l.google.com:19302',
} as const;

/** Built-in TURN relay from turn-service.json, or null when not set up. */
export const TURN_SERVICE: { readonly iceServers: readonly RTCIceServer[]; readonly label: string } | null = __TURN_SERVICE__
  ? { iceServers: __TURN_SERVICE__.iceServers, label: 'ExpressTURN' }
  : null;

/** localStorage key for the only data this app stores between visits (network settings, never credentials). */
export const SETTINGS_STORAGE_KEY = 'p2p-drive.network-settings.v1';

/** Name prefix of per-tab Web Locks and private-storage folders used for incoming files. */
export const STORAGE_NAMESPACE = 'p2p-drive-incoming';
