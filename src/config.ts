/**
 * Central configuration. Every limit that protects memory, disk or the
 * protocol lives here so it can be reviewed in one place.
 */

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

export const APP_NAME = 'P2P Drive';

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

export const PROTOCOL = {
  /** Largest JSON control message accepted from a peer. */
  maxControlMessageChars: 8 * KiB,
  /** Maximum control messages per second before the peer is disconnected. */
  maxControlMessagesPerSecond: 200,
} as const;

/**
 * Optional short-code rendezvous server (see server/ and docs/SIGNALING.md).
 * Set at build time with VITE_RENDEZVOUS_URL. Without it the app uses long
 * codes only. Must be HTTPS (plain HTTP is accepted only for localhost).
 */
export const RENDEZVOUS = {
  url: parseRendezvousUrl(import.meta.env.VITE_RENDEZVOUS_URL),
  requestTimeoutMs: 10_000,
  pollIntervalMs: 1_500,
} as const;

function parseRendezvousUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Optional public STUN server. It is OFF unless the user turns it on.
 * A STUN server learns the public IP address of each browser that asks it,
 * but never sees file contents or signaling codes.
 */
export const PUBLIC_STUN_SERVER = {
  label: 'Google public STUN',
  url: 'stun:stun.l.google.com:19302',
} as const;

/** localStorage key for the only data this app stores between visits (network settings, never credentials). */
export const SETTINGS_STORAGE_KEY = 'p2p-drive.network-settings.v1';

/** Name prefix of per-tab Web Locks and private-storage folders used for incoming files. */
export const STORAGE_NAMESPACE = 'p2p-drive-incoming';
