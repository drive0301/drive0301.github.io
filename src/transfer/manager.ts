import { TRANSFER } from '../config';
import { bytesEqual, fromHex, toHex } from '../lib/bytes';
import { AppError, userMessage } from '../lib/errors';
import { randomId } from '../lib/random';
import { decodeFrame, encodeFrame } from '../protocol/frames';
import type { ControlMessage, RejectReason } from '../protocol/messages';
import { paddingChunks } from '../privacy/padme';
import { sanitizeFileName, sanitizeMimeType } from './filename';
import { ChunkHashList } from './hashList';
import { SpeedMeter } from './speed';
import { storageError, type IncomingSink, type IncomingStorage, type StoredFile } from './storage';

/** What the transfer engine needs from the connection. Implemented over RTCDataChannel and, in tests, in memory. */
export interface TransferLink {
  sendControl(message: ControlMessage): void;
  sendBinary(frame: Uint8Array<ArrayBuffer>): void;
  bufferedAmount(): number;
  /** Largest message the peer accepts, from SCTP negotiation. */
  readonly maxMessageBytes: number;
}

export type TransferDirection = 'send' | 'receive';

export type TransferStatus =
  | 'queued' // waiting for earlier files to finish
  | 'offered' // announced to the peer, waiting for acceptance
  | 'active' // bytes are moving
  | 'verifying' // all bytes sent/received, checking the SHA-256 hash list
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'rejected';

export const FINAL_STATUSES: ReadonlySet<TransferStatus> = new Set(['done', 'failed', 'cancelled', 'rejected']);

export interface TransferView {
  readonly id: string;
  readonly direction: TransferDirection;
  readonly name: string;
  readonly size: number;
  readonly mime: string;
  readonly status: TransferStatus;
  /** Bytes confirmed: for sending, written by the receiver; for receiving, written locally. */
  readonly bytes: number;
  readonly rate: number | null;
  readonly eta: number | null;
  readonly verified: boolean;
  readonly error: string | null;
  /** Extra information for the person, e.g. that hidden photo info was removed. */
  readonly note: string | null;
  readonly createdAt: number;
  readonly finishedAt: number | null;
}

export interface ReceivedFile {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly mime: string;
  /** Kept encrypted until the person asks for it. */
  readonly stored: StoredFile;
  readonly receivedAt: number;
}

export interface TransferEvents {
  /** Something changed; read `views()` for the new state. */
  onChange(): void;
  onReceived(file: ReceivedFile): void;
  /** The peer broke the protocol. The connection must be closed. */
  onFatal(error: AppError): void;
}

const REJECT_MESSAGES: Record<RejectReason, string> = {
  'too-large': 'The other device cannot accept a file this large.',
  'no-space': 'The other device does not have enough free storage.',
  'too-many': 'The other device has reached its limit of received files for this session.',
  busy: 'The other device is busy receiving another file.',
  'bad-offer': 'The other device could not accept this file.',
};

interface Outgoing {
  view: Mutable<TransferView>;
  file: File;
  handle: number;
  answer: 'accepted' | RejectReason | null;
  stored: number;
  chunkSize: number;
  chunks: number;
  /** Filler chunks after the real ones (size hiding). */
  pad: number;
  result: boolean | null;
  cancelled: 'local' | 'remote' | null;
  lastProgress: number;
  meter: SpeedMeter;
}

interface Incoming {
  view: Mutable<TransferView>;
  handle: number;
  chunkSize: number;
  chunks: number;
  pad: number;
  sink: IncomingSink | null;
  hashes: ChunkHashList;
  received: number;
  stored: number;
  writes: Promise<void>;
  writeError: unknown;
  ended: boolean;
  meter: SpeedMeter;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Sends and receives files over an authenticated link.
 *
 * Sending: files go one at a time. Each file is announced (file-offer), and
 * after the receiver accepts, chunks are read from disk lazily with
 * File.slice(), hashed, framed and sent. At most `windowChunks` chunks may be
 * unacknowledged, and sending pauses while the DataChannel buffer is full, so
 * neither side ever holds more than a few megabytes in memory.
 *
 * Receiving: one file at a time. Every frame is checked (handle, index,
 * length, flow-control window) before its bytes are hashed and written to
 * storage. When the sender's hash-list root arrives it is compared with the
 * root computed locally; only a matching file is offered for download.
 */
export class TransferManager {
  private readonly outgoing = new Map<string, Outgoing>();
  private readonly sendQueue: Outgoing[] = [];
  private sending: Outgoing | null = null;
  private incoming: Incoming | null = null;
  private readonly finished = new Map<string, TransferView>();
  private readonly order: string[] = [];
  private nextHandle = 1;
  private receivedCount = 0;
  private offersSeen = 0;
  private wakers: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly link: TransferLink,
    private readonly storage: IncomingStorage,
    private readonly events: TransferEvents,
  ) {}

  // ───────────────────────── public API ─────────────────────────

  views(): TransferView[] {
    const out: TransferView[] = [];
    for (const id of this.order) {
      const live = this.outgoing.get(id)?.view ?? (this.incoming?.view.id === id ? this.incoming.view : undefined);
      const view = live ?? this.finished.get(id);
      if (view) out.push({ ...view });
    }
    return out;
  }

  get receivedFiles(): number {
    return this.receivedCount;
  }

  enqueue(files: readonly File[], notes: readonly (string | null)[] = []): void {
    if (this.disposed) return;
    for (const [i, file] of files.entries()) {
      const id = randomId();
      const item: Outgoing = {
        view: {
          id,
          direction: 'send',
          name: file.name,
          size: file.size,
          mime: file.type,
          status: 'queued',
          bytes: 0,
          rate: null,
          eta: null,
          verified: false,
          error: null,
          note: notes[i] ?? null,
          createdAt: Date.now(),
          finishedAt: null,
        },
        file,
        handle: this.nextHandle++ >>> 0,
        answer: null,
        stored: 0,
        chunkSize: 0,
        chunks: 0,
        pad: 0,
        result: null,
        cancelled: null,
        lastProgress: performance.now(),
        meter: new SpeedMeter(),
      };
      this.outgoing.set(id, item);
      this.order.push(id);
      this.sendQueue.push(item);
    }
    this.events.onChange();
    this.pump();
  }

  cancel(id: string): void {
    const out = this.outgoing.get(id);
    if (out && !FINAL_STATUSES.has(out.view.status)) {
      out.cancelled = 'local';
      if (out.view.status === 'queued') {
        this.sendQueue.splice(this.sendQueue.indexOf(out), 1);
        this.finishOutgoing(out, 'cancelled', 'Cancelled by you.');
      } else {
        this.safeSend({ t: 'file-cancel', id });
      }
      this.wake();
      return;
    }
    const inc = this.incoming;
    if (inc?.view.id === id) {
      this.safeSend({ t: 'file-cancel', id });
      void this.finishIncoming(inc, 'cancelled', 'Cancelled by you.');
    }
  }

  /** The DataChannel buffer drained; sending may continue. */
  notifyDrain(): void {
    this.wake();
  }

  /** Stop everything (connection closed). Unfinished transfers are marked failed. */
  dispose(reason: string): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const out of this.outgoing.values()) {
      if (!FINAL_STATUSES.has(out.view.status)) this.finishOutgoing(out, 'failed', reason);
    }
    this.sendQueue.length = 0;
    if (this.incoming) void this.finishIncoming(this.incoming, 'failed', reason);
    this.wake();
    this.events.onChange();
  }

  /** Route a file-* control message from the peer. */
  handleControl(message: ControlMessage): void {
    try {
      switch (message.t) {
        case 'file-offer':
          this.onOffer(message).catch((error: unknown) => this.fatal(error));
          return;
        case 'file-accept':
        case 'file-reject':
        case 'file-ack':
        case 'file-result':
          this.onSenderReply(message);
          return;
        case 'file-end':
          this.onEnd(message.id, message.root).catch((error: unknown) => this.fatal(error));
          return;
        case 'file-cancel':
          this.onRemoteCancel(message.id);
          return;
        default:
          throw violation(`Unexpected ${message.t}`);
      }
    } catch (error) {
      this.fatal(error);
    }
  }

  /** Route a binary chunk frame from the peer. */
  handleBinary(buffer: ArrayBuffer): void {
    try {
      this.onFrame(buffer);
    } catch (error) {
      this.fatal(error);
    }
  }

  // ───────────────────────── sending ─────────────────────────

  private pump(): void {
    if (this.sending || this.disposed) return;
    const next = this.sendQueue.shift();
    if (!next) return;
    this.sending = next;
    void this.runOutgoing(next).finally(() => {
      this.sending = null;
      this.pump();
    });
  }

  private chunkSizeForLink(): number {
    return chunkSizeFor(this.link.maxMessageBytes);
  }

  private async runOutgoing(out: Outgoing): Promise<void> {
    const { view, file } = out;
    try {
      out.chunkSize = this.chunkSizeForLink();
      out.chunks = Math.ceil(file.size / out.chunkSize);
      out.pad = paddingChunks(out.chunks);
      const hashes = new ChunkHashList(file.size, out.chunks);

      view.status = 'offered';
      out.lastProgress = performance.now();
      this.link.sendControl({
        t: 'file-offer',
        id: view.id,
        handle: out.handle,
        name: file.name.slice(0, 1024),
        size: file.size,
        mime: file.type.slice(0, 1024),
        chunkSize: out.chunkSize,
        chunks: out.chunks,
        pad: out.pad,
      });
      this.events.onChange();

      await this.waitFor(out, () => out.answer !== null);
      if (out.answer !== 'accepted') {
        const reason = out.answer ?? 'bad-offer';
        this.finishOutgoing(out, 'rejected', REJECT_MESSAGES[reason]);
        return;
      }

      view.status = 'active';
      out.meter.record(0);
      this.events.onChange();

      for (let index = 0; index < out.chunks; index++) {
        // Flow control: bounded unacknowledged chunks and bounded DataChannel buffer.
        await this.waitFor(
          out,
          () => index - out.stored < TRANSFER.windowChunks && this.link.bufferedAmount() <= TRANSFER.bufferHighWaterBytes,
        );
        const start = index * out.chunkSize;
        const end = Math.min(file.size, start + out.chunkSize);
        // Only this chunk is read into memory; the rest of the file stays on disk.
        const chunk = new Uint8Array(await file.slice(start, end).arrayBuffer());
        this.throwIfStopped(out);
        await hashes.add(chunk);
        this.throwIfStopped(out);
        this.link.sendBinary(encodeFrame(out.handle, index, chunk));
      }
      // Filler chunks: empty frames that the sealed channel pads to full chunk
      // size, so the size on the wire is only a coarse Padmé bucket.
      const total = out.chunks + out.pad;
      for (let index = out.chunks; index < total; index++) {
        await this.waitFor(
          out,
          () => index - out.stored < TRANSFER.windowChunks && this.link.bufferedAmount() <= TRANSFER.bufferHighWaterBytes,
        );
        this.link.sendBinary(encodeFrame(out.handle, index, EMPTY));
      }

      const root = await hashes.root();
      this.throwIfStopped(out);
      view.status = 'verifying';
      this.link.sendControl({ t: 'file-end', id: view.id, root: toHex(root) });
      this.events.onChange();

      await this.waitFor(out, () => out.result !== null);
      if (out.result) {
        view.verified = true;
        this.finishOutgoing(out, 'done', null);
      } else {
        this.finishOutgoing(out, 'failed', 'The file arrived damaged (SHA-256 check failed) and was discarded.');
      }
    } catch (error) {
      if (FINAL_STATUSES.has(view.status)) return;
      if (out.cancelled === 'local') this.finishOutgoing(out, 'cancelled', 'Cancelled by you.');
      else if (out.cancelled === 'remote') this.finishOutgoing(out, 'cancelled', 'Cancelled by the other person.');
      else this.finishOutgoing(out, 'failed', userMessage(error));
    }
  }

  private onSenderReply(message: Extract<ControlMessage, { t: 'file-accept' | 'file-reject' | 'file-ack' | 'file-result' }>): void {
    const out = this.outgoing.get(message.id);
    if (!out) {
      if (this.finished.has(message.id) || this.isKnownIncoming(message.id)) return;
      throw violation(`Reply for unknown transfer`);
    }
    if (FINAL_STATUSES.has(out.view.status)) return; // late message after local cancel
    out.lastProgress = performance.now();

    switch (message.t) {
      case 'file-accept':
      case 'file-reject':
        if (out.view.status !== 'offered' || out.answer !== null) throw violation('Unexpected answer');
        out.answer = message.t === 'file-accept' ? 'accepted' : message.reason;
        break;
      case 'file-ack': {
        if (out.view.status !== 'active' && out.view.status !== 'verifying') throw violation('Unexpected ack');
        if (message.stored < out.stored || message.stored > out.chunks + out.pad) throw violation('Ack out of range');
        out.stored = message.stored;
        const bytes = Math.min(out.view.size, out.stored * out.chunkSize);
        out.view.bytes = bytes;
        out.meter.record(bytes);
        out.view.rate = out.meter.rate();
        out.view.eta = out.meter.eta(out.view.size, bytes);
        this.events.onChange();
        break;
      }
      case 'file-result':
        if (out.view.status !== 'verifying' || out.result !== null) throw violation('Unexpected result');
        out.result = message.ok;
        break;
    }
    this.wake();
  }

  private finishOutgoing(out: Outgoing, status: TransferStatus, error: string | null): void {
    if (FINAL_STATUSES.has(out.view.status)) return;
    out.view.status = status;
    out.view.error = error;
    out.view.rate = null;
    out.view.eta = null;
    out.view.finishedAt = Date.now();
    if (status === 'done') out.view.bytes = out.view.size;
    this.outgoing.delete(out.view.id);
    this.finished.set(out.view.id, out.view);
    this.events.onChange();
  }

  private throwIfStopped(out: Outgoing): void {
    if (this.disposed) throw new AppError('disconnected', 'The connection was lost.');
    if (out.cancelled) throw new AppError('cancelled', 'Cancelled.');
  }

  /** Wait until `ready()` is true, re-checking whenever something happens. Fails on cancel, disconnect or stall. */
  private async waitFor(out: Outgoing, ready: () => boolean): Promise<void> {
    for (;;) {
      this.throwIfStopped(out);
      if (ready()) return;
      if (performance.now() - out.lastProgress > TRANSFER.stallTimeoutMs) {
        throw new AppError('connection-timeout', 'The transfer stalled: the other device stopped responding.');
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        this.wakers.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  private wake(): void {
    const wakers = this.wakers;
    this.wakers = [];
    for (const wake of wakers) wake();
  }

  // ───────────────────────── receiving ─────────────────────────

  private isKnownIncoming(id: string): boolean {
    return this.incoming?.view.id === id || this.finished.has(id);
  }

  private async onOffer(offer: Extract<ControlMessage, { t: 'file-offer' }>): Promise<void> {
    if (this.outgoing.has(offer.id) || this.isKnownIncoming(offer.id)) throw violation('Duplicate transfer id');
    const reject = (reason: RejectReason) => this.safeSend({ t: 'file-reject', id: offer.id, reason });

    // Bound the bookkeeping a peer can make this tab do by flooding offers.
    if (++this.offersSeen > TRANSFER.maxReceivedFilesPerSession) {
      reject('too-many');
      return;
    }
    // A well-behaved sender never sends two files at once; refuse rather than queue.
    if (this.incoming) {
      reject('busy');
      return;
    }

    const inc: Incoming = {
      view: {
        id: offer.id,
        direction: 'receive',
        name: sanitizeFileName(offer.name),
        size: offer.size,
        mime: sanitizeMimeType(offer.mime),
        status: 'offered',
        bytes: 0,
        rate: null,
        eta: null,
        verified: false,
        error: null,
        note: null,
        createdAt: Date.now(),
        finishedAt: null,
      },
      handle: offer.handle,
      chunkSize: offer.chunkSize,
      chunks: offer.chunks,
      pad: offer.pad,
      sink: null,
      hashes: new ChunkHashList(offer.size, offer.chunks),
      received: 0,
      stored: 0,
      writes: Promise.resolve(),
      writeError: null,
      ended: false,
      meter: new SpeedMeter(),
    };
    // Claim the receive slot before any await so a second offer is refused.
    this.incoming = inc;
    this.order.push(inc.view.id);
    this.events.onChange();

    let reason: RejectReason | null = null;
    if (this.receivedCount >= TRANSFER.maxReceivedFilesPerSession) reason = 'too-many';
    else if (offer.size > this.storage.maxFileBytes) reason = 'too-large';
    else if (offer.chunkSize > Math.max(this.link.maxMessageBytes, 1024 * 1024)) reason = 'bad-offer';
    else if (!(await this.storage.hasSpaceFor(offer.size))) reason = 'no-space';

    if (reason === null) {
      try {
        inc.sink = await this.storage.createSink(inc.view.id);
      } catch (error) {
        if (import.meta.env.DEV) console.warn('Could not create storage for an incoming file.', error);
        reason = 'no-space';
      }
    }

    if (this.incoming !== inc || this.disposed) {
      await inc.sink?.abort();
      return;
    }
    if (reason !== null) {
      reject(reason);
      this.closeIncoming(inc, 'rejected', `Declined automatically: ${REJECT_MESSAGES[reason].replace('The other device', 'this device')}`);
      return;
    }

    inc.view.status = 'active';
    inc.meter.record(0);
    this.link.sendControl({ t: 'file-accept', id: inc.view.id });
    this.events.onChange();
  }

  private onFrame(buffer: ArrayBuffer): void {
    const frame = decodeFrame(buffer);
    const inc = this.incoming;
    if (!inc || inc.view.status !== 'active' || frame.handle !== inc.handle) {
      // A frame can legitimately arrive just after this side cancelled; drop it.
      if (inc === null && this.recentlyCancelledHandle === frame.handle) return;
      throw violation('Frame for no active transfer');
    }
    if (inc.ended || frame.index !== inc.received) throw violation('Frame out of order');
    if (inc.received - inc.stored >= TRANSFER.windowChunks + TRANSFER.ackEveryChunks) {
      throw violation('Sender ignored flow control');
    }
    if (frame.index >= inc.chunks) {
      // Filler chunk (size hiding): must be empty, is counted for flow control, never stored.
      if (frame.index >= inc.chunks + inc.pad || frame.payload.length !== 0) throw violation('Bad filler frame');
      inc.received++;
      inc.writes = inc.writes.then(() => {
        if (inc.writeError || FINAL_STATUSES.has(inc.view.status)) return;
        inc.stored++;
        this.ackIfDue(inc);
      });
      return;
    }
    const expected = frame.index < inc.chunks - 1 ? inc.chunkSize : inc.view.size - inc.chunkSize * (inc.chunks - 1);
    if (frame.payload.length !== expected) throw violation('Frame has wrong length');

    inc.received++;
    const payload = frame.payload;
    inc.writes = inc.writes.then(async () => {
      if (inc.writeError || FINAL_STATUSES.has(inc.view.status) || !inc.sink) return;
      try {
        await inc.hashes.add(payload);
        await inc.sink.write(payload);
      } catch (error) {
        inc.writeError = error;
        this.safeSend({ t: 'file-cancel', id: inc.view.id });
        void this.finishIncoming(inc, 'failed', userMessage(storageError(error)));
        return;
      }
      inc.stored++;
      const bytes = inc.view.bytes + payload.length;
      inc.view.bytes = bytes;
      inc.meter.record(bytes);
      inc.view.rate = inc.meter.rate();
      inc.view.eta = inc.meter.eta(inc.view.size, bytes);
      this.ackIfDue(inc);
      this.events.onChange();
    });
  }

  private ackIfDue(inc: Incoming): void {
    if (inc.stored % TRANSFER.ackEveryChunks === 0 || inc.stored === inc.chunks + inc.pad) {
      this.safeSend({ t: 'file-ack', id: inc.view.id, stored: inc.stored });
    }
  }

  private recentlyCancelledHandle: number | null = null;

  private async onEnd(id: string, rootHex: string): Promise<void> {
    const inc = this.incoming;
    if (!inc || inc.view.id !== id) {
      if (this.finished.has(id)) return;
      throw violation('End for unknown transfer');
    }
    if (inc.view.status !== 'active' || inc.ended || inc.received !== inc.chunks + inc.pad) throw violation('End before all chunks');
    inc.ended = true;
    await inc.writes;
    if (FINAL_STATUSES.has(inc.view.status) || !inc.sink) return;

    inc.view.status = 'verifying';
    this.events.onChange();
    let stored: StoredFile;
    try {
      const root = await inc.hashes.root();
      if (!bytesEqual(root, fromHex(rootHex))) {
        this.safeSend({ t: 'file-result', id, ok: false });
        await this.finishIncoming(inc, 'failed', 'The file arrived damaged (SHA-256 check failed) and was discarded.');
        return;
      }
      // Close the stored file before reporting success, so the sender only
      // moves on to its next file once this side is ready for it.
      stored = await inc.sink.finish();
    } catch (error) {
      this.safeSend({ t: 'file-cancel', id });
      await this.finishIncoming(inc, 'failed', userMessage(storageError(error)));
      return;
    }
    if (this.incoming !== inc) {
      await this.storage.remove(id);
      return;
    }
    inc.view.verified = true;
    this.receivedCount++;
    this.closeIncoming(inc, 'done', null);
    this.safeSend({ t: 'file-result', id, ok: true });
    this.events.onReceived({
        id,
        name: inc.view.name,
        size: inc.view.size,
        mime: inc.view.mime,
        stored,
        receivedAt: Date.now(),
    });
  }

  private onRemoteCancel(id: string): void {
    const out = this.outgoing.get(id);
    if (out) {
      out.cancelled = 'remote';
      this.wake();
      return;
    }
    const inc = this.incoming;
    if (inc?.view.id === id) {
      void this.finishIncoming(inc, 'cancelled', 'Cancelled by the other person.');
      return;
    }
    if (!this.finished.has(id)) throw violation('Cancel for unknown transfer');
  }

  /** Mark an incoming transfer as finished and delete any partial data. */
  private async finishIncoming(inc: Incoming, status: TransferStatus, error: string | null): Promise<void> {
    if (this.incoming !== inc) return;
    this.closeIncoming(inc, status, error);
    await inc.sink?.abort().catch(() => undefined);
  }

  private closeIncoming(inc: Incoming, status: TransferStatus, error: string | null): void {
    inc.view.status = status;
    inc.view.error = error;
    inc.view.rate = null;
    inc.view.eta = null;
    inc.view.finishedAt = Date.now();
    this.finished.set(inc.view.id, inc.view);
    if (this.incoming === inc) {
      this.incoming = null;
      this.recentlyCancelledHandle = status === 'done' ? null : inc.handle;
    }
    this.events.onChange();
  }

  // ───────────────────────── helpers ─────────────────────────

  private safeSend(message: ControlMessage): void {
    if (this.disposed) return;
    try {
      this.link.sendControl(message);
    } catch {
      // The connection is closing; the controller will dispose this manager.
    }
  }

  private fatal(error: unknown): void {
    const appError =
      error instanceof AppError ? error : new AppError('protocol-violation', 'The connection was closed after an unexpected error.', { cause: error });
    this.events.onFatal(appError);
  }
}

const EMPTY = new Uint8Array(0);

/** Chunk payload size used for a link whose messages may be at most `maxMessageBytes`. */
export function chunkSizeFor(maxMessageBytes: number): number {
  const limit = Math.max(0, maxMessageBytes - TRANSFER.frameHeaderBytes);
  let size = Math.min(TRANSFER.chunkBytes, limit);
  size = Math.floor(size / 1024) * 1024;
  return Math.max(size, Math.min(TRANSFER.minChunkBytes, limit));
}

function violation(reason: string): AppError {
  return new AppError('protocol-violation', 'The other device sent invalid data, so the connection was closed.', {
    cause: new Error(reason),
  });
}
