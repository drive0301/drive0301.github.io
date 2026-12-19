import { afterEach, describe, expect, it, vi } from 'vitest';
import { paddingChunks } from '../privacy/padme';
import { TRANSFER } from '../config';
import { AppError } from '../lib/errors';
import { parseControlMessage, serializeControlMessage, type ControlMessage } from '../protocol/messages';
import { FINAL_STATUSES, TransferManager, type ReceivedFile, type TransferLink } from '../transfer/manager';
import { MemoryStorage, type IncomingStorage } from '../transfer/storage';

/**
 * Two TransferManagers connected by an in-memory, ordered, reliable link that
 * behaves like a DataChannel: messages are delivered asynchronously, in order,
 * and every control message goes through the real parser.
 */
interface Peer {
  manager: TransferManager;
  received: ReceivedFile[];
  fatal: AppError[];
}

interface Pair {
  a: Peer;
  b: Peer;
  /** Optional hook to alter or drop frames travelling a → b. */
  tamperAtoB: { frame?: (bytes: Uint8Array) => Uint8Array | null; control?: (m: ControlMessage) => ControlMessage | null };
}

function makePair(storageB: IncomingStorage = new MemoryStorage(), maxMessageBytes = 64 * 1024 + 64): Pair {
  const queue: (() => void)[] = [];
  let scheduled = false;
  const deliver = (fn: () => void) => {
    queue.push(fn);
    if (!scheduled) {
      scheduled = true;
      setTimeout(function run() {
        const next = queue.shift();
        if (next) next();
        if (queue.length > 0) setTimeout(run, 0);
        else scheduled = false;
      }, 0);
    }
  };

  const pair = {} as Pair;
  pair.tamperAtoB = {};
  const peers: Peer[] = [];

  const makeLink = (to: () => Peer, fromA: boolean): TransferLink => ({
    maxMessageBytes,
    bufferedAmount: () => 0,
    sendControl(message) {
      let text = serializeControlMessage(message);
      if (fromA && pair.tamperAtoB.control) {
        const altered = pair.tamperAtoB.control(message);
        if (!altered) return;
        text = serializeControlMessage(altered);
      }
      deliver(() => to().manager.handleControl(parseControlMessage(text)));
    },
    sendBinary(frame) {
      let copy: Uint8Array | null = frame.slice();
      if (fromA && pair.tamperAtoB.frame) copy = pair.tamperAtoB.frame(copy);
      if (!copy) return;
      const buffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer;
      deliver(() => to().manager.handleBinary(buffer));
    },
  });

  const makePeer = (link: TransferLink, storage: IncomingStorage): Peer => {
    const peer: Peer = { manager: null as unknown as TransferManager, received: [], fatal: [] };
    peer.manager = new TransferManager(link, storage, {
      onChange: () => undefined,
      onReceived: (file) => peer.received.push(file),
      onFatal: (error) => peer.fatal.push(error),
    });
    return peer;
  };

  peers[0] = makePeer(makeLink(() => peers[1]!, true), new MemoryStorage());
  peers[1] = makePeer(makeLink(() => peers[0]!, false), storageB);
  pair.a = peers[0];
  pair.b = peers[1];
  return pair;
}

function randomFile(size: number, name = 'data.bin', type = 'application/octet-stream'): File {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, Math.min(size, i + 65536)));
  return new File([bytes], name, { type });
}

async function receivedBytes(file: ReceivedFile): Promise<Uint8Array> {
  const opened = await file.stored.open();
  try {
    return await bytesOf(opened.blob);
  } finally {
    opened.release();
  }
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

async function settle(peer: Peer, count = 1, timeoutMs = 20_000): Promise<void> {
  await vi.waitFor(
    () => {
      const views = peer.manager.views();
      if (views.length < count || !views.every((v) => FINAL_STATUSES.has(v.status))) throw new Error('not finished');
    },
    { timeout: timeoutMs, interval: 10 },
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('file transfer engine', () => {
  it('transfers a multi-chunk file intact and verifies it', async () => {
    const { a, b } = makePair();
    const file = randomFile(TRANSFER.chunkBytes * 5 + 1234, 'photo.jpg', 'image/jpeg');
    a.manager.enqueue([file]);
    await settle(a);
    await settle(b);
    expect(a.manager.views()[0]).toMatchObject({ status: 'done', verified: true, bytes: file.size });
    expect(b.received).toHaveLength(1);
    expect(b.received[0]).toMatchObject({ name: 'photo.jpg', size: file.size, mime: 'image/jpeg' });
    expect(await receivedBytes(b.received[0]!)).toEqual(await bytesOf(file));
    expect(a.fatal).toEqual([]);
    expect(b.fatal).toEqual([]);
  });

  it('transfers several files in order, including an empty one', async () => {
    const { a, b } = makePair();
    const files = [randomFile(10, 'one.txt'), randomFile(0, 'empty.txt'), randomFile(TRANSFER.chunkBytes * 2, 'three.bin')];
    a.manager.enqueue(files);
    await settle(a, 3);
    await settle(b, 3);
    expect(b.received.map((f) => f.name)).toEqual(['one.txt', 'empty.txt', 'three.bin']);
    for (const [i, file] of files.entries()) expect(await receivedBytes(b.received[i]!)).toEqual(await bytesOf(file));
  });

  it('does not start the next file before the receiver has finished storing the previous one', async () => {
    // Real disk storage takes time to close a file; the next offer must not race it.
    class SlowStorage extends MemoryStorage {
      override async createSink() {
        const sink = await super.createSink();
        return {
          ...sink,
          finish: async () => {
            await new Promise((r) => setTimeout(r, 50));
            return sink.finish();
          },
        };
      }
    }
    const { a, b } = makePair(new SlowStorage());
    a.manager.enqueue([randomFile(70_000, 'a'), randomFile(10, 'b'), randomFile(0, 'c')]);
    await settle(a, 3);
    expect(a.manager.views().map((v) => v.status)).toEqual(['done', 'done', 'done']);
    expect(b.received.map((f) => f.name)).toEqual(['a', 'b', 'c']);
  });

  it('works in both directions at the same time', async () => {
    const { a, b } = makePair();
    const fa = randomFile(200_000, 'from-a.bin');
    const fb = randomFile(150_000, 'from-b.bin');
    a.manager.enqueue([fa]);
    b.manager.enqueue([fb]);
    await settle(a, 2);
    await settle(b, 2);
    expect(await receivedBytes(b.received[0]!)).toEqual(await bytesOf(fa));
    expect(await receivedBytes(a.received[0]!)).toEqual(await bytesOf(fb));
  });

  it('adapts chunk size to a small peer message limit', async () => {
    const { a, b } = makePair(new MemoryStorage(), 16 * 1024 + 8);
    const file = randomFile(100_000);
    a.manager.enqueue([file]);
    await settle(a);
    expect(await receivedBytes(b.received[0]!)).toEqual(await bytesOf(file));
  });

  it('discards a file whose bytes were altered in transit', async () => {
    const pair = makePair();
    let n = 0;
    pair.tamperAtoB.frame = (bytes) => {
      if (n++ === 1) bytes[bytes.length - 1]! ^= 0xff;
      return bytes;
    };
    pair.a.manager.enqueue([randomFile(TRANSFER.chunkBytes * 3)]);
    await settle(pair.a);
    await settle(pair.b);
    expect(pair.a.manager.views()[0]).toMatchObject({ status: 'failed', verified: false });
    expect(pair.b.manager.views()[0]).toMatchObject({ status: 'failed' });
    expect(pair.b.received).toEqual([]);
  });

  it('discards a file when the announced hash does not match', async () => {
    const pair = makePair();
    pair.tamperAtoB.control = (m) => (m.t === 'file-end' ? { ...m, root: '0'.repeat(64) } : m);
    pair.a.manager.enqueue([randomFile(5000)]);
    await settle(pair.a);
    expect(pair.a.manager.views()[0]?.status).toBe('failed');
    expect(pair.b.received).toEqual([]);
  });

  it('lets the sender cancel mid-transfer and cleans up the receiver', async () => {
    const { a, b } = makePair();
    a.manager.enqueue([randomFile(TRANSFER.chunkBytes * 200)]);
    await vi.waitFor(() => expect(b.manager.views()[0]?.bytes ?? 0).toBeGreaterThan(0), { timeout: 10_000, interval: 5 });
    a.manager.cancel(a.manager.views()[0]!.id);
    await settle(a);
    await settle(b);
    expect(a.manager.views()[0]?.status).toBe('cancelled');
    expect(b.manager.views()[0]?.status).toBe('cancelled');
    expect(b.received).toEqual([]);
    expect(a.fatal).toEqual([]);
    expect(b.fatal).toEqual([]);
  });

  it('lets the receiver cancel mid-transfer', async () => {
    const { a, b } = makePair();
    a.manager.enqueue([randomFile(TRANSFER.chunkBytes * 200)]);
    await vi.waitFor(() => expect(b.manager.views()[0]?.bytes ?? 0).toBeGreaterThan(0), { timeout: 10_000, interval: 5 });
    b.manager.cancel(b.manager.views()[0]!.id);
    await settle(a);
    await settle(b);
    expect(a.manager.views()[0]).toMatchObject({ status: 'cancelled', error: 'Cancelled by the other person.' });
    expect(b.manager.views()[0]?.status).toBe('cancelled');
    expect(a.fatal).toEqual([]);
    expect(b.fatal).toEqual([]);
  });

  it('removes a queued file before it starts', async () => {
    const { a, b } = makePair();
    a.manager.enqueue([randomFile(TRANSFER.chunkBytes * 50, 'first'), randomFile(10, 'second')]);
    const second = a.manager.views()[1]!;
    a.manager.cancel(second.id);
    await settle(a, 2);
    expect(a.manager.views().map((v) => v.status)).toEqual(['done', 'cancelled']);
    expect(b.received.map((f) => f.name)).toEqual(['first']);
  });

  it('declines files larger than the receiver allows', async () => {
    const { a, b } = makePair(new MemoryStorage(1000));
    a.manager.enqueue([randomFile(2000, 'big.bin'), randomFile(500, 'small.bin')]);
    await settle(a, 2);
    expect(a.manager.views().map((v) => v.status)).toEqual(['rejected', 'done']);
    expect(b.received.map((f) => f.name)).toEqual(['small.bin']);
  });

  it('declines files when the receiver lacks storage space', async () => {
    const storage = new MemoryStorage();
    storage.hasSpaceFor = () => Promise.resolve(false);
    const { a } = makePair(storage);
    a.manager.enqueue([randomFile(100)]);
    await settle(a);
    expect(a.manager.views()[0]).toMatchObject({ status: 'rejected', error: 'The other device does not have enough free storage.' });
  });

  it('marks everything failed when the connection drops', async () => {
    const { a, b } = makePair();
    a.manager.enqueue([randomFile(TRANSFER.chunkBytes * 200), randomFile(10)]);
    await vi.waitFor(() => expect(b.manager.views()[0]?.bytes ?? 0).toBeGreaterThan(0), { timeout: 10_000, interval: 5 });
    a.manager.dispose('Connection lost.');
    b.manager.dispose('Connection lost.');
    expect(a.manager.views().map((v) => v.status)).toEqual(['failed', 'failed']);
    expect(b.manager.views()[0]?.status).toBe('failed');
  });

  it('sanitises the file name announced by the sender', async () => {
    const { a, b } = makePair();
    a.manager.enqueue([randomFile(5, '../../secret.txt')]);
    await settle(a);
    expect(b.received[0]?.name).toBe('_.._secret.txt');
  });
});

describe('protocol abuse by a malicious sender', () => {
  function receiverOnly() {
    const sent: ControlMessage[] = [];
    const fatal: AppError[] = [];
    const manager = new TransferManager(
      { maxMessageBytes: 65_600, bufferedAmount: () => 0, sendControl: (m) => sent.push(m), sendBinary: () => undefined },
      new MemoryStorage(),
      { onChange: () => undefined, onReceived: () => undefined, onFatal: (e) => fatal.push(e) },
    );
    return { manager, sent, fatal };
  }
  const ID = '0123456789abcdef0123456789abcdef';
  const offer = (size: number, chunkSize = 1024): ControlMessage => ({
    t: 'file-offer',
    id: ID,
    handle: 9,
    name: 'x',
    size,
    mime: '',
    chunkSize,
    chunks: Math.ceil(size / chunkSize),
    pad: paddingChunks(Math.ceil(size / chunkSize)),
  });
  const frame = (handle: number, index: number, length: number) => {
    const buf = new ArrayBuffer(8 + length);
    const view = new DataView(buf);
    view.setUint32(0, handle);
    view.setUint32(4, index);
    return buf;
  };
  const accepted = async (r: ReturnType<typeof receiverOnly>) => {
    await vi.waitFor(() => expect(r.sent.some((m) => m.t === 'file-accept')).toBe(true));
  };

  it('closes on file data that was never announced', () => {
    const r = receiverOnly();
    r.manager.handleBinary(frame(1, 0, 10));
    expect(r.fatal[0]?.code).toBe('protocol-violation');
  });

  it('closes on chunks out of order', async () => {
    const r = receiverOnly();
    r.manager.handleControl(offer(4096));
    await accepted(r);
    r.manager.handleBinary(frame(9, 1, 1024));
    expect(r.fatal[0]?.code).toBe('protocol-violation');
  });

  it('closes on a chunk of the wrong length', async () => {
    const r = receiverOnly();
    r.manager.handleControl(offer(4096));
    await accepted(r);
    r.manager.handleBinary(frame(9, 0, 1000));
    expect(r.fatal[0]?.code).toBe('protocol-violation');
  });

  it('closes when the end marker arrives before all chunks', async () => {
    const r = receiverOnly();
    r.manager.handleControl(offer(4096));
    await accepted(r);
    r.manager.handleBinary(frame(9, 0, 1024));
    r.manager.handleControl({ t: 'file-end', id: ID, root: 'a'.repeat(64) });
    await vi.waitFor(() => expect(r.fatal[0]?.code).toBe('protocol-violation'));
  });

  it('closes when the sender ignores flow control', async () => {
    const r = receiverOnly();
    const chunks = TRANSFER.windowChunks + TRANSFER.ackEveryChunks + 5;
    r.manager.handleControl(offer(1024 * chunks));
    await accepted(r);
    // Deliver frames synchronously, faster than the receiver can store them.
    for (let i = 0; i < chunks && r.fatal.length === 0; i++) r.manager.handleBinary(frame(9, i, 1024));
    expect(r.fatal[0]?.code).toBe('protocol-violation');
  });

  it('refuses a second file while one is in progress', async () => {
    const r = receiverOnly();
    r.manager.handleControl(offer(4096));
    await accepted(r);
    r.manager.handleControl({ ...offer(10), id: 'f'.repeat(32) } as ControlMessage);
    await vi.waitFor(() => expect(r.sent).toContainEqual({ t: 'file-reject', id: 'f'.repeat(32), reason: 'busy' }));
  });

  it('closes on replies for transfers that never existed', () => {
    const r = receiverOnly();
    r.manager.handleControl({ t: 'file-ack', id: ID, stored: 1 });
    expect(r.fatal[0]?.code).toBe('protocol-violation');
  });
});
