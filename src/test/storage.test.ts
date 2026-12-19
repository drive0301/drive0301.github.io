import { describe, expect, it } from 'vitest';
import { encryptingSink, MemoryStorage, type RawSink, type Scratch } from '../transfer/storage';

/** A raw sink that records exactly what reaches "disk". */
function recordingSink() {
  const written: Uint8Array[] = [];
  let finished: Uint8Array[] = written;
  const sink: RawSink = {
    write(chunk) {
      written.push(chunk.slice());
      return Promise.resolve();
    },
    finish() {
      return Promise.resolve(new Blob(finished as BlobPart[]));
    },
    abort() {
      written.length = 0;
      return Promise.resolve();
    },
  };
  return {
    sink,
    written,
    tamper(fn: (parts: Uint8Array[]) => Uint8Array[]) {
      finished = fn(written.map((p) => p.slice()));
    },
  };
}

function memoryScratch(): Promise<Scratch> {
  const parts: Blob[] = [];
  return Promise.resolve({
    sink: {
      write: (c) => (parts.push(new Blob([c])), Promise.resolve()),
      finish: () => Promise.resolve(new Blob(parts)),
      abort: () => Promise.resolve(),
    },
    remove: () => Promise.resolve(),
  });
}

const text = (n: number, fill: string) => new TextEncoder().encode(fill.repeat(n));

describe('received files at rest', () => {
  it('never writes plain file data to storage', async () => {
    const raw = recordingSink();
    const sink = await encryptingSink(raw.sink, memoryScratch);
    const chunks = [text(1000, 'SECRET-'), text(500, 'PASSWORD-'), text(3, 'Z')];
    for (const c of chunks) await sink.write(c);
    const stored = await sink.finish();
    expect(stored.size).toBe(7000 + 4500 + 3);
    const onDisk = new TextDecoder().decode(new Uint8Array(await new Blob(raw.written as BlobPart[]).arrayBuffer()));
    expect(onDisk).not.toContain('SECRET');
    expect(onDisk).not.toContain('PASSWORD');
    // Each chunk carries a 16-byte authentication tag.
    expect(raw.written.map((c) => c.length)).toEqual(chunks.map((c) => c.length + 16));

    const opened = await stored.open();
    const plain = new Uint8Array(await opened.blob.arrayBuffer());
    expect(plain).toEqual(new Uint8Array([...chunks[0]!, ...chunks[1]!, ...chunks[2]!]));
    opened.release();
  });

  it('refuses to open data that was changed on disk', async () => {
    const raw = recordingSink();
    const sink = await encryptingSink(raw.sink, memoryScratch);
    await sink.write(text(100, 'a'));
    await sink.write(text(100, 'b'));
    raw.tamper((parts) => {
      parts[1]![5]! ^= 1;
      return parts;
    });
    const stored = await sink.finish();
    await expect(stored.open()).rejects.toThrow();
  });

  it('refuses chunks that were swapped around', async () => {
    const raw = recordingSink();
    const sink = await encryptingSink(raw.sink, memoryScratch);
    await sink.write(text(100, 'a'));
    await sink.write(text(100, 'b'));
    raw.tamper((parts) => [parts[1]!, parts[0]!]);
    await expect((await sink.finish()).open()).rejects.toThrow();
  });

  it('uses a different key for every file', async () => {
    const r1 = recordingSink();
    const r2 = recordingSink();
    const s1 = await encryptingSink(r1.sink, memoryScratch);
    const s2 = await encryptingSink(r2.sink, memoryScratch);
    await s1.write(text(64, 'x'));
    await s2.write(text(64, 'x'));
    expect(r1.written[0]).not.toEqual(r2.written[0]);
  });

  it('memory storage round-trips an empty file', async () => {
    const sink = await new MemoryStorage().createSink();
    const stored = await sink.finish();
    expect(stored.size).toBe(0);
    expect((await stored.open()).blob.size).toBe(0);
  });
});
