import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { PAD } from '../config';
import { AppError } from '../lib/errors';
import { PadSession } from '../pad/padSession';

/** Two pads joined by an in-memory "connection" that delivers messages when asked. */
function pair() {
  const toB: Uint8Array[] = [];
  const toA: Uint8Array[] = [];
  const a = new PadSession((d) => toB.push(d.slice()));
  const b = new PadSession((d) => toA.push(d.slice()));
  const deliver = () => {
    for (let i = 0; i < 50 && (toA.length || toB.length); i++) {
      vi.advanceTimersByTime(PAD.flushMs);
      while (toB.length) b.handle(toB.shift()!);
      while (toA.length) a.handle(toA.shift()!);
      vi.advanceTimersByTime(PAD.flushMs);
    }
  };
  const settle = () => {
    vi.advanceTimersByTime(PAD.flushMs);
    deliver();
  };
  return { a, b, toA, toB, settle };
}

function expectViolation(fn: () => void) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('protocol-violation');
    return;
  }
  throw new Error('expected a protocol violation');
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('shared pad', () => {
  it('syncs text both ways and merges simultaneous typing the same on both sides', () => {
    const { a, b, settle } = pair();
    a.start();
    b.start();
    settle();
    a.text.insert(0, 'hello');
    settle();
    expect(b.text.toJSON()).toBe('hello');
    b.text.insert(5, ' world');
    settle();
    expect(a.text.toJSON()).toBe('hello world');

    // Both edit before either hears from the other.
    a.text.insert(0, '>> ');
    b.text.insert(b.text.length, '!');
    b.text.delete(0, 1);
    settle();
    expect(a.text.toJSON()).toBe(b.text.toJSON());
    expect(a.text.toJSON()).toBe('>> ello world!');
  });

  it('sends typing in batches, not one message per keystroke', () => {
    const { a, b, toB, settle } = pair();
    a.start();
    b.start();
    settle();
    for (const ch of 'typing fast') a.text.insert(a.text.length, ch);
    expect(toB.length).toBe(0); // nothing leaves before the batch interval
    vi.advanceTimersByTime(PAD.flushMs);
    expect(toB.length).toBe(1);
    settle();
    expect(b.text.toJSON()).toBe('typing fast');
  });

  it('splits a big paste into pieces and puts it back together', () => {
    const { a, b, toB, settle } = pair();
    a.start();
    b.start();
    settle();
    const big = 'x'.repeat(200_000);
    a.text.insert(0, big);
    vi.advanceTimersByTime(PAD.flushMs);
    expect(toB.length).toBeGreaterThan(5);
    for (const m of toB) expect(m.length).toBeLessThanOrEqual(PAD.fragmentBytes + 1);
    settle();
    expect(b.text.toJSON()).toBe(big);
  });

  it('a pad that joins late gets everything through the state exchange', () => {
    const toB: Uint8Array[] = [];
    const toA: Uint8Array[] = [];
    const a = new PadSession((d) => toB.push(d.slice()));
    a.text.insert(0, 'written before the other side was listening');
    vi.advanceTimersByTime(PAD.flushMs);
    toB.length = 0; // lost
    const b = new PadSession((d) => toA.push(d.slice()));
    a.start();
    b.start();
    for (let i = 0; i < 5; i++) {
      while (toB.length) b.handle(toB.shift()!);
      while (toA.length) a.handle(toA.shift()!);
    }
    expect(b.text.toJSON()).toBe('written before the other side was listening');
  });

  it('shares the language, and ignores a language it does not know', () => {
    const { a, b, settle } = pair();
    a.start();
    b.start();
    settle();
    a.setLanguage('python');
    settle();
    expect(b.getView().language).toBe('python');
    // A hostile peer writes something odd into the shared settings.
    const rogue = new Y.Doc();
    Y.applyUpdate(rogue, Y.encodeStateAsUpdate(a.doc));
    rogue.getMap('meta').set('lang', '<script>');
    const update = Y.encodeStateAsUpdate(rogue, Y.encodeStateVector(b.doc));
    b.handle(new Uint8Array([3, ...update]));
    expect(b.getView().language).toBe('plain');
  });

  it('shows the friend cursor where they put it, even after text is added before it', () => {
    const { a, b, settle } = pair();
    a.start();
    b.start();
    settle();
    a.text.insert(0, 'line one\nline two');
    settle();
    a.setLocalCursor({ anchor: 9, head: 13 });
    settle();
    expect(b.remoteRange()).toEqual({ anchor: 9, head: 13 });
    b.text.insert(0, 'NEW ');
    settle();
    expect(b.remoteRange()).toEqual({ anchor: 13, head: 17 });
    a.setLocalCursor(null);
    settle();
    expect(b.remoteRange()).toBeNull();
  });

  it('clear removes the text for both, and undo brings it back', () => {
    const { a, b, settle } = pair();
    a.start();
    b.start();
    settle();
    a.text.insert(0, 'keep me');
    settle();
    a.undoManager.stopCapturing(); // separate undo steps (the library keeps its own clock)
    a.clear();
    settle();
    expect(b.text.toJSON()).toBe('');
    a.undoManager.undo();
    settle();
    expect(b.text.toJSON()).toBe('keep me');
  });

  it('undo only undoes your own typing, never the friendâ€™s', () => {
    const { a, b, settle } = pair();
    a.start();
    b.start();
    settle();
    b.text.insert(0, 'friend ');
    settle();
    a.text.insert(a.text.length, 'mine');
    settle();
    a.undoManager.undo();
    settle();
    expect(a.text.toJSON()).toBe('friend ');
    expect(b.text.toJSON()).toBe('friend ');
  });

  it('without a connection the pad works locally and sends nothing', () => {
    const local = new PadSession(null);
    expect(local.getView().live).toBe(false);
    local.start();
    local.text.insert(0, 'draft');
    local.setLanguage('markdown');
    local.setLocalCursor({ anchor: 1, head: 3 });
    vi.advanceTimersByTime(PAD.flushMs * 3);
    expect(local.text.toJSON()).toBe('draft');
    expect(local.getView().language).toBe('markdown');
    expect(local.getView().chars).toBe(5);
    local.clear();
    expect(local.text.toJSON()).toBe('');
    local.handle(new Uint8Array([3, 1, 2, 3])); // ignored: not connected
    local.destroy();
  });

  it('after the connection ends nothing more is sent or accepted', () => {
    const { a, b, toB, settle } = pair();
    a.start();
    b.start();
    settle();
    a.detach();
    expect(a.getView().live).toBe(false);
    a.text.insert(0, 'local only');
    vi.advanceTimersByTime(PAD.flushMs * 3);
    expect(toB.length).toBe(0);
    b.text.insert(0, 'late');
    vi.advanceTimersByTime(PAD.flushMs);
    a.handle(new Uint8Array([99])); // ignored, not even checked
    expect(a.text.toJSON()).toBe('local only');
  });

  describe('rejects bad data from the other side', () => {
    it('unknown or empty messages', () => {
      const { b } = pair();
      expectViolation(() => b.handle(new Uint8Array([])));
      expectViolation(() => pair().b.handle(new Uint8Array([9, 1, 2])));
    });

    it('a broken update', () => {
      expectViolation(() => pair().b.handle(new Uint8Array([3, 255, 255, 255, 255, 1, 2, 3])));
    });

    it('a broken or repeated state vector', () => {
      expectViolation(() => pair().b.handle(new Uint8Array([1, 255, 255, 255, 255, 255])));
      const { b } = pair();
      b.handle(new Uint8Array([1, 0]));
      expectViolation(() => b.handle(new Uint8Array([1, 0])));
    });

    it('an update bigger than the limit', () => {
      const { b } = pair();
      const piece = new Uint8Array(PAD.fragmentBytes + 1);
      piece[0] = 2;
      expectViolation(() => {
        for (let i = 0; i <= PAD.maxUpdateBytes / PAD.fragmentBytes + 1; i++) b.handle(piece);
      });
    });

    it('text far over the size limit', () => {
      const { b } = pair();
      const rogue = new Y.Doc();
      rogue.getText('pad').insert(0, 'y'.repeat(PAD.maxChars + PAD.remoteSlackChars + 1));
      const update = Y.encodeStateAsUpdate(rogue);
      expectViolation(() => {
        for (let offset = 0; offset < update.length; offset += PAD.fragmentBytes) {
          const last = offset + PAD.fragmentBytes >= update.length;
          b.handle(new Uint8Array([last ? 3 : 2, ...update.subarray(offset, offset + PAD.fragmentBytes)]));
        }
      });
    });

    it('a malformed cursor', () => {
      expectViolation(() => pair().b.handle(new Uint8Array([4, 1, 0, 50, 1])));
      expectViolation(() => pair().b.handle(new Uint8Array([4, 7])));
    });

    it('a flood of messages', () => {
      vi.useRealTimers();
      const { b } = pair();
      expectViolation(() => {
        for (let i = 0; i < PAD.maxMessagesPerSecond + 5; i++) b.handle(new Uint8Array([4, 0]));
      });
    });
  });
});
