import * as Y from 'yjs';
import { PAD } from '../config';
import { AppError } from '../lib/errors';
import { MessageRateLimiter } from '../protocol/messages';
import { isPadLanguage, type PadLanguage } from './languages';

/**
 * Shared pad: one live text document for the two connected people.
 *
 * - Both sides hold a Yjs document (a CRDT), so typing at the same time
 *   always merges the same way on both screens, without a server.
 * - Every pad message travels inside the encrypted connection (DTLS plus the
 *   AES-256-GCM layer, sealed as MESSAGE_KIND.pad), after the safety-number
 *   check. Nothing is ever written to disk, browser storage or any server.
 * - Without a connection the pad is local: you can read and type, nothing is
 *   sent. A new connection always starts a new, empty pad (the controller
 *   throws the old one away), so old text never reaches a new person.
 * - No names, colours or IDs are exchanged. The other person is "Friend" on
 *   your screen and you are "Friend" on theirs.
 * - Local typing is collected and sent at most every PAD.flushMs, and every
 *   message is padded like a control message, so keystrokes aren't sent one
 *   by one. With "Hide when files are sent" on, pad messages are hidden in
 *   the constant stream like everything else.
 *
 * Pad message format (the plaintext inside one sealed message):
 *   STATE      1 ‖ Yjs state vector         "here's what I already have"
 *   PART       2 ‖ piece of a Yjs update    more pieces follow
 *   END        3 ‖ last piece of an update  apply the update now
 *   CURSOR     4 ‖ 0                        no cursor
 *              4 ‖ 1 ‖ u16 len ‖ anchor ‖ u16 len ‖ head   (Yjs relative positions)
 */

const TYPE = { state: 1, part: 2, end: 3, cursor: 4 } as const;

/** Transaction origin for changes that came from the other side. */
const REMOTE = Symbol('pad-remote');

export interface RemoteCursor {
  readonly anchor: Y.RelativePosition;
  readonly head: Y.RelativePosition;
}

export interface PadView {
  /** True while connected: edits are shared. False without a connection: local only, still editable. */
  readonly live: boolean;
  readonly language: PadLanguage;
  readonly chars: number;
  /** When the other side last changed the text (ms since epoch), 0 if never. */
  readonly remoteEditAt: number;
  readonly remoteCursor: RemoteCursor | null;
  /** Bumps on every change, so React re-renders. */
  readonly version: number;
}

export class PadSession {
  readonly doc = new Y.Doc({ gc: true });
  readonly text: Y.Text = this.doc.getText('pad');
  private readonly meta: Y.Map<unknown> = this.doc.getMap('meta');
  /** Undo/redo of this side's own edits only (never the other person's). */
  readonly undoManager = new Y.UndoManager(this.text);

  private view: PadView;
  private readonly listeners = new Set<() => void>();
  private pending: Uint8Array[] = [];
  /** Cursor waiting to be sent: undefined = nothing new, null = hidden. */
  private cursorOut: Uint8Array | null | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private assembling: Uint8Array[] = [];
  private assemblingBytes = 0;
  private receivedBytes = 0;
  private stateSeen = false;
  private readonly limiter = new MessageRateLimiter(PAD.maxMessagesPerSecond);

  /** Pass `send` for a pad shared over a connection; null for a local pad. */
  constructor(private readonly send: ((data: Uint8Array) => void) | null) {
    this.view = { live: send !== null, language: 'plain', chars: 0, remoteEditAt: 0, remoteCursor: null, version: 0 };
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || !this.view.live) return;
      this.pending.push(update);
      this.scheduleFlush();
    });
    this.text.observe((event) => {
      const remote = event.transaction.origin === REMOTE;
      this.update({ chars: this.text.length, ...(remote ? { remoteEditAt: Date.now() } : {}) });
    });
    this.meta.observe(() => this.update({ language: this.readLanguage() }));
  }

  // ───────────── React store ─────────────

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): PadView => this.view;

  private update(patch: Partial<PadView>): void {
    this.view = { ...this.view, ...patch, version: this.view.version + 1 };
    for (const listener of this.listeners) listener();
  }

  // ───────────── local actions ─────────────

  /** Tell the other side what this side already has; it answers with what's missing. */
  start(): void {
    if (!this.view.live) return;
    this.sendNow(prefixed(TYPE.state, Y.encodeStateVector(this.doc)));
  }

  setLanguage(language: PadLanguage): void {
    if (language === this.view.language) return;
    this.meta.set('lang', language);
  }

  /** Remove all text, for both people when connected (can be undone). */
  clear(): void {
    if (this.text.length === 0) return;
    this.text.delete(0, this.text.length);
  }

  /** Share where this side's cursor (or selection) is. Pass null to hide it. */
  setLocalCursor(range: { anchor: number; head: number } | null): void {
    if (!this.view.live) return;
    if (range === null) {
      this.cursorOut = null;
    } else {
      const length = this.text.length;
      const anchor = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(this.text, Math.min(range.anchor, length)));
      const head = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(this.text, Math.min(range.head, length)));
      const out = new Uint8Array(2 + 2 + anchor.length + 2 + head.length);
      const dv = new DataView(out.buffer);
      out[0] = TYPE.cursor;
      out[1] = 1;
      dv.setUint16(2, anchor.length);
      out.set(anchor, 4);
      dv.setUint16(4 + anchor.length, head.length);
      out.set(head, 6 + anchor.length);
      this.cursorOut = out;
    }
    this.scheduleFlush();
  }

  /** Absolute position of the other person's cursor, or null. */
  remoteRange(): { anchor: number; head: number } | null {
    const cursor = this.view.remoteCursor;
    if (!cursor) return null;
    const anchor = Y.createAbsolutePositionFromRelativePosition(cursor.anchor, this.doc);
    const head = Y.createAbsolutePositionFromRelativePosition(cursor.head, this.doc);
    if (!anchor || !head || anchor.type !== this.text || head.type !== this.text) return null;
    const max = this.text.length;
    return { anchor: Math.min(anchor.index, max), head: Math.min(head.index, max) };
  }

  /** The connection ended: stop sharing. The text stays, and can still be edited locally. */
  detach(): void {
    if (!this.view.live) return;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.pending = [];
    this.cursorOut = undefined;
    this.assembling = [];
    this.update({ live: false, remoteCursor: null });
  }

  /** Forget everything (Wipe all, or a new connection). */
  destroy(): void {
    this.detach();
    this.undoManager.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }

  // ───────────── sending ─────────────

  private scheduleFlush(): void {
    if (this.flushTimer || !this.view.live) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, PAD.flushMs);
  }

  private flush(): void {
    if (!this.view.live) return;
    if (this.pending.length > 0) {
      const update = Y.mergeUpdates(this.pending);
      this.pending = [];
      this.sendUpdate(update);
    }
    if (this.cursorOut !== undefined) {
      const cursor = this.cursorOut ?? new Uint8Array([TYPE.cursor, 0]);
      this.cursorOut = undefined;
      this.sendNow(cursor);
    }
  }

  private sendUpdate(update: Uint8Array): void {
    for (let offset = 0; offset < update.length || offset === 0; offset += PAD.fragmentBytes) {
      const piece = update.subarray(offset, offset + PAD.fragmentBytes);
      const last = offset + PAD.fragmentBytes >= update.length;
      this.sendNow(prefixed(last ? TYPE.end : TYPE.part, piece));
      if (last) break;
    }
  }

  private sendNow(data: Uint8Array): void {
    try {
      this.send?.(data);
    } catch {
      // The connection is closing; the controller detaches the pad.
    }
  }

  // ───────────── receiving ─────────────

  /** Handle one pad message from the other side. Throws a protocol violation on bad data. */
  handle(data: Uint8Array): void {
    if (!this.view.live) return;
    this.limiter.check();
    this.receivedBytes += data.length;
    if (this.receivedBytes > PAD.maxSessionBytes) throw violation('Too much pad data');
    if (data.length < 1) throw violation('Empty pad message');
    const body = data.subarray(1);
    switch (data[0]) {
      case TYPE.state: {
        if (this.stateSeen) throw violation('Pad state sent twice');
        this.stateSeen = true;
        let missing: Uint8Array;
        try {
          missing = Y.encodeStateAsUpdate(this.doc, body);
        } catch (error) {
          throw violation('Bad pad state vector', error);
        }
        this.sendUpdate(missing);
        return;
      }
      case TYPE.part:
      case TYPE.end: {
        this.assemblingBytes += body.length;
        if (this.assemblingBytes > PAD.maxUpdateBytes) throw violation('Pad update too large');
        this.assembling.push(body.slice());
        if (data[0] === TYPE.part) return;
        const update = join(this.assembling, this.assemblingBytes);
        this.assembling = [];
        this.assemblingBytes = 0;
        try {
          Y.applyUpdate(this.doc, update, REMOTE);
        } catch (error) {
          throw violation('Bad pad update', error);
        }
        if (this.text.length > PAD.maxChars + PAD.remoteSlackChars) throw violation('Pad text too long');
        return;
      }
      case TYPE.cursor: {
        this.update({ remoteCursor: parseCursor(body) });
        return;
      }
      default:
        throw violation('Unknown pad message');
    }
  }

  private readLanguage(): PadLanguage {
    const value = this.meta.get('lang');
    return isPadLanguage(value) ? value : 'plain';
  }
}

function parseCursor(body: Uint8Array): RemoteCursor | null {
  if (body.length === 1 && body[0] === 0) return null;
  if (body.length < 5 || body[0] !== 1) throw violation('Bad pad cursor');
  const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const anchorLength = dv.getUint16(1);
  if (3 + anchorLength + 2 > body.length) throw violation('Bad pad cursor');
  const headLength = dv.getUint16(3 + anchorLength);
  if (5 + anchorLength + headLength !== body.length) throw violation('Bad pad cursor');
  try {
    return {
      anchor: Y.decodeRelativePosition(body.slice(3, 3 + anchorLength)),
      head: Y.decodeRelativePosition(body.slice(5 + anchorLength)),
    };
  } catch (error) {
    throw violation('Bad pad cursor', error);
  }
}

function prefixed(type: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + body.length);
  out[0] = type;
  out.set(body, 1);
  return out;
}

function join(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function violation(reason: string, cause?: unknown): AppError {
  return new AppError('protocol-violation', 'The other device sent invalid shared-pad data, so the connection was closed.', {
    cause: new Error(reason, { cause }),
  });
}
