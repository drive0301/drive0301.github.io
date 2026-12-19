import { describe, expect, it } from 'vitest';
import { toHex } from '../lib/bytes';
import { decodeFrame, encodeFrame } from '../protocol/frames';
import { MessageRateLimiter, parseControlMessage } from '../protocol/messages';
import { sanitizeFileName, sanitizeMimeType } from '../transfer/filename';
import { ChunkHashList } from '../transfer/hashList';

const ID = '0123456789abcdef0123456789abcdef';

describe('control message validation', () => {
  it('accepts a valid file offer', () => {
    const msg = { t: 'file-offer', id: ID, handle: 1, name: 'a.txt', size: 100, mime: 'text/plain', chunkSize: 1024, chunks: 1, pad: 0 };
    expect(parseControlMessage(JSON.stringify(msg))).toEqual(msg);
  });

  it.each([
    ['not JSON', '{'],
    ['an array', '[]'],
    ['unknown type', JSON.stringify({ t: 'evil' })],
    ['extra field', JSON.stringify({ t: 'bye', x: 1 })],
    ['prototype key', '{"t":"bye","__proto__":{}}'],
    ['bad id', JSON.stringify({ t: 'file-accept', id: 'zz' })],
    ['negative size', JSON.stringify({ t: 'file-offer', id: ID, handle: 1, name: 'a', size: -1, mime: '', chunkSize: 1024, chunks: 0, pad: 0 })],
    ['wrong chunk count', JSON.stringify({ t: 'file-offer', id: ID, handle: 1, name: 'a', size: 5000, mime: '', chunkSize: 1024, chunks: 2, pad: 0 })],
    ['huge chunk size', JSON.stringify({ t: 'file-offer', id: ID, handle: 1, name: 'a', size: 1, mime: '', chunkSize: 1e9, chunks: 1, pad: 0 })],
    ['wrong field type', JSON.stringify({ t: 'file-result', id: ID, ok: 'yes' })],
    ['wrong size padding', JSON.stringify({ t: 'file-offer', id: ID, handle: 1, name: 'a', size: 9 * 1024, mime: '', chunkSize: 1024, chunks: 9, pad: 0 })],
    ['cover-mode without flag', JSON.stringify({ t: 'cover-mode' })],
    ['oversized message', JSON.stringify({ t: 'file-offer', id: ID, handle: 1, name: 'x'.repeat(10000), size: 1, mime: '', chunkSize: 1024, chunks: 1, pad: 0 })],
  ])('rejects %s', (_label, text) => {
    expect(() => parseControlMessage(text)).toThrow(expect.objectContaining({ code: 'protocol-violation' }) as Error);
  });

  it('rate-limits floods', () => {
    const limiter = new MessageRateLimiter(5);
    for (let i = 0; i < 5; i++) limiter.check(1000);
    expect(() => limiter.check(1000)).toThrow();
    expect(() => limiter.check(2001)).not.toThrow();
  });
});

describe('binary frames', () => {
  it('round-trips header and payload', () => {
    const frame = encodeFrame(7, 42, new Uint8Array([1, 2, 3]));
    const decoded = decodeFrame(frame.buffer);
    expect(decoded.handle).toBe(7);
    expect(decoded.index).toBe(42);
    expect([...decoded.payload]).toEqual([1, 2, 3]);
  });

  it('rejects frames shorter than the header', () => {
    expect(() => decodeFrame(new ArrayBuffer(3))).toThrow(expect.objectContaining({ code: 'protocol-violation' }) as Error);
  });
});

describe('file name sanitising', () => {
  it.each([
    ['../../etc/passwd', '_.._etc_passwd'],
    ['C:\\Windows\\evil.exe', 'C__Windows_evil.exe'],
    ['report.pdf', 'report.pdf'],
    ['  spaced  name .txt  ', 'spaced name .txt'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['...', 'file'],
    ['', 'file'],
    ['a' + String.fromCharCode(7) + 'b' + String.fromCharCode(0) + 'c', 'abc'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  it('removes right-to-left override characters that disguise extensions', () => {
    const disguised = 'invoice' + String.fromCharCode(0x202e) + 'fdp.exe';
    expect(sanitizeFileName(disguised)).toBe('invoicefdp.exe');
  });

  it('limits length but keeps the extension', () => {
    const name = sanitizeFileName('x'.repeat(500) + '.tar.gz');
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith('.gz')).toBe(true);
  });

  it('only keeps well-formed MIME types', () => {
    expect(sanitizeMimeType('image/PNG')).toBe('image/png');
    expect(sanitizeMimeType('text/html; charset=utf-8')).toBe('');
    expect(sanitizeMimeType('<script>')).toBe('');
  });
});

describe('SHA-256 hash list', () => {
  async function rootOf(chunks: number[][], size: number): Promise<string> {
    const list = new ChunkHashList(size, chunks.length);
    for (const c of chunks) await list.add(new Uint8Array(c));
    return toHex(await list.root());
  }

  it('changes when any byte, the order or the size changes', async () => {
    const base = await rootOf([[1, 2], [3]], 3);
    expect(await rootOf([[1, 2], [3]], 3)).toBe(base);
    expect(await rootOf([[1, 9], [3]], 3)).not.toBe(base);
    expect(await rootOf([[3], [1, 2]], 3)).not.toBe(base);
    expect(await rootOf([[1, 2], [3]], 4)).not.toBe(base);
  });

  it('refuses extra chunks and incomplete roots', async () => {
    const list = new ChunkHashList(1, 1);
    await expect(list.root()).rejects.toThrow();
    await list.add(new Uint8Array([1]));
    await expect(list.add(new Uint8Array([2]))).rejects.toThrow();
  });
});

describe('Padmé size padding', () => {
  it('matches the published examples and stays within ~12% overhead', async () => {
    const { padme, paddingChunks } = await import('../privacy/padme');
    expect(padme(0)).toBe(0);
    expect(padme(1)).toBe(1);
    expect(padme(9)).toBe(10);
    expect(padme(100)).toBe(104);
    expect(padme(1000)).toBe(1024);
    for (let n = 1; n < 300_000; n += 7) {
      const p = padme(n);
      expect(p).toBeGreaterThanOrEqual(n);
      expect(p / n).toBeLessThanOrEqual(1.12);
    }
    // Different sizes fall into the same bucket: an observer can't tell them apart.
    expect(padme(1000)).toBe(padme(993));
    expect(paddingChunks(9)).toBe(1);
  });
});
