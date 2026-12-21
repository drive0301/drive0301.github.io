import { STORAGE_NAMESPACE, TRANSFER } from '../config';
import { AppError } from '../lib/errors';
import { randomId } from '../lib/random';

/**
 * Where incoming file data is kept until the person downloads it.
 *
 * Preferred: the browser's Origin Private File System (OPFS). Chunks are
 * written straight to disk, so a large file never has to fit in memory. The
 * data is private to this site, invisible to other sites and to the user's
 * normal folders, and is deleted when the file is removed, the tab closes,
 * or (if the tab crashed) the next time the app is opened.
 *
 * Fallback (browsers without OPFS writable streams): chunks are kept as Blob
 * parts, which browsers may page to disk, under a much smaller size limit.
 *
 * Either way, every chunk is encrypted (AES-256-GCM) before it is stored,
 * with a fresh key per file that exists only in this tab's memory and can't
 * be exported. If the browser crashes or the tab is killed, whatever is left
 * on disk is unreadable. A file is decrypted only when the person asks for it
 * (download), into a temporary copy that is deleted again soon after.
 */

export interface IncomingSink {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Close and return the stored (still encrypted) file. */
  finish(): Promise<StoredFile>;
  /** Stop writing and delete anything stored so far. */
  abort(): Promise<void>;
}

export interface StoredFile {
  /** Size of the original (decrypted) file in bytes. */
  readonly size: number;
  /** Decrypt into a Blob. Call `release` once the Blob is no longer needed. */
  open(): Promise<OpenedFile>;
}

export interface OpenedFile {
  readonly blob: Blob;
  release(): void;
}

/** Unencrypted storage underneath the encryption layer. */
export interface RawSink {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  finish(): Promise<Blob>;
  abort(): Promise<void>;
}

export interface Scratch {
  readonly sink: RawSink;
  remove(): Promise<void>;
}

const TAG_BYTES = 16;

/**
 * Files up to this size are decrypted into memory only when downloaded, so no
 * plain copy is ever written to the site's storage. Larger files need a
 * temporary decrypted copy on disk, deleted again about a minute later.
 */
export const DECRYPT_IN_MEMORY_MAX_BYTES = 64 * 1024 * 1024;

function chunkNonce(index: number): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(index));
  return iv;
}

/**
 * Wrap a raw sink so each chunk is sealed with AES-GCM under a per-file,
 * non-extractable key. The nonce is the chunk index, so chunks can't be
 * reordered or swapped without failing authentication.
 */
export async function encryptingSink(raw: RawSink, scratch: (size: number) => Promise<Scratch>): Promise<IncomingSink> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const lengths: number[] = [];
  let size = 0;
  return {
    async write(chunk) {
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: chunkNonce(lengths.length) }, key, chunk);
      lengths.push(chunk.length);
      size += chunk.length;
      await raw.write(new Uint8Array(sealed));
    },
    async finish() {
      const encrypted = await raw.finish();
      return {
        size,
        async open() {
          const target = await scratch(size);
          try {
            let offset = 0;
            for (const [index, length] of lengths.entries()) {
              const record = await encrypted.slice(offset, offset + length + TAG_BYTES).arrayBuffer();
              offset += length + TAG_BYTES;
              const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: chunkNonce(index) }, key, record);
              await target.sink.write(new Uint8Array(plain));
            }
            const blob = await target.sink.finish();
            return { blob, release: () => void target.remove() };
          } catch (error) {
            await target.sink.abort().catch(() => undefined);
            await target.remove();
            throw error;
          }
        },
      };
    },
    abort: () => raw.abort(),
  };
}

export interface IncomingStorage {
  readonly mode: 'disk' | 'memory';
  readonly maxFileBytes: number;
  /** True if there is room for `bytes` more, keeping a safety margin. */
  hasSpaceFor(bytes: number): Promise<boolean>;
  createSink(id: string): Promise<IncomingSink>;
  /** Delete a finished file's stored data. */
  remove(id: string): Promise<void>;
  /** Delete everything this tab stored. */
  dispose(): Promise<void>;
}

export async function openIncomingStorage(): Promise<IncomingStorage> {
  if (opfsWritableSupported()) {
    try {
      return await OpfsStorage.open();
    } catch (error) {
      if (import.meta.env.DEV) console.warn('Private disk storage unavailable, using memory instead.', error);
    }
  }
  return new MemoryStorage();
}

function opfsWritableSupported(): boolean {
  // Older browsers lack some of these even though the TypeScript DOM types declare them.
  return (
    typeof navigator !== 'undefined' &&
    'storage' in navigator &&
    typeof navigator.storage.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype &&
    'locks' in navigator &&
    typeof navigator.locks.request === 'function'
  );
}

class OpfsStorage implements IncomingStorage {
  readonly mode = 'disk';
  readonly maxFileBytes = TRANSFER.maxFileBytesDisk;
  private releaseLock: () => void = () => undefined;

  private constructor(
    private readonly root: FileSystemDirectoryHandle,
    private readonly dir: FileSystemDirectoryHandle,
    private readonly dirName: string,
  ) {}

  static async open(): Promise<OpfsStorage> {
    const opfs = await navigator.storage.getDirectory();
    const root = await opfs.getDirectoryHandle(STORAGE_NAMESPACE, { create: true });
    const tabId = randomId(8);
    const lockName = `${STORAGE_NAMESPACE}:${tabId}`;

    // Hold a Web Lock for this tab's lifetime. Other tabs use it to tell a live
    // tab's folder (lock held) from one left behind by a closed tab (lock free).
    let release: () => void = () => undefined;
    await new Promise<void>((acquired) => {
      void navigator.locks.request(lockName, () => {
        acquired();
        return new Promise<void>((resolve) => (release = resolve));
      });
    });

    await sweepAbandonedFolders(root);
    const dir = await root.getDirectoryHandle(tabId, { create: true });
    const storage = new OpfsStorage(root, dir, tabId);
    storage.releaseLock = release;
    return storage;
  }

  async hasSpaceFor(bytes: number): Promise<boolean> {
    try {
      const { quota, usage } = await navigator.storage.estimate();
      if (quota === undefined || usage === undefined) return true;
      return quota - usage - TRANSFER.storageSafetyMarginBytes >= bytes;
    } catch {
      return true;
    }
  }

  createSink(id: string): Promise<IncomingSink> {
    return this.rawSink(id).then((raw) =>
      encryptingSink(raw, async (size) => {
        if (size <= DECRYPT_IN_MEMORY_MAX_BYTES) return { sink: memorySink(), remove: () => Promise.resolve() };
        const name = `${id}.open-${randomId(6)}`;
        return { sink: await this.rawSink(name), remove: () => this.remove(name) };
      }),
    );
  }

  private async rawSink(id: string): Promise<RawSink> {
    const handle = await this.dir.getFileHandle(id, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    let closed = false;
    const remove = () => this.remove(id);
    return {
      async write(chunk) {
        await writable.write(chunk);
      },
      async finish() {
        closed = true;
        await writable.close();
        return handle.getFile();
      },
      async abort() {
        if (!closed) {
          closed = true;
          await writable.abort().catch(() => undefined);
        }
        await remove();
      },
    };
  }

  async remove(id: string): Promise<void> {
    await this.dir.removeEntry(id).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    await this.root.removeEntry(this.dirName, { recursive: true }).catch(() => undefined);
    this.releaseLock();
  }
}

/** Remove folders whose owning tab no longer holds its lock (closed or crashed tabs). */
async function sweepAbandonedFolders(root: FileSystemDirectoryHandle): Promise<void> {
  try {
    const snapshot = await navigator.locks.query();
    const held = new Set((snapshot.held ?? []).map((lock) => lock.name));
    const pending = new Set((snapshot.pending ?? []).map((lock) => lock.name));
    const names: string[] = [];
    // `keys()` is part of the File System spec but missing from some TS DOM typings.
    const iterable = root as unknown as { keys(): AsyncIterable<string> };
    for await (const name of iterable.keys()) names.push(name);
    for (const name of names) {
      const lockName = `${STORAGE_NAMESPACE}:${name}`;
      if (!held.has(lockName) && !pending.has(lockName)) {
        await root.removeEntry(name, { recursive: true }).catch(() => undefined);
      }
    }
  } catch (error) {
    if (import.meta.env.DEV) console.warn('Could not clean up old incoming files.', error);
  }
}

export class MemoryStorage implements IncomingStorage {
  readonly mode = 'memory';

  constructor(readonly maxFileBytes: number = TRANSFER.maxFileBytesMemory) {}

  hasSpaceFor(): Promise<boolean> {
    return Promise.resolve(true);
  }

  createSink(): Promise<IncomingSink> {
    return encryptingSink(memorySink(), () => Promise.resolve({ sink: memorySink(), remove: () => Promise.resolve() }));
  }

  remove(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}

function memorySink(): RawSink {
    let parts: Blob[] = [];
    return {
      write(chunk) {
        parts.push(new Blob([chunk]));
        return Promise.resolve();
      },
      finish() {
        const blob = new Blob(parts, { type: 'application/octet-stream' });
        parts = [];
        return Promise.resolve(blob);
      },
      abort() {
        parts = [];
        return Promise.resolve();
      },
    };
}

export function storageError(cause: unknown): AppError {
  return new AppError('storage', 'The file could not be saved in this browser. It may be out of storage space.', { cause });
}
