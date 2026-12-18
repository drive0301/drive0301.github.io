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
 */

export interface IncomingSink {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Close and return the stored file as a Blob ready for download. */
  finish(): Promise<Blob>;
  /** Stop writing and delete anything stored so far. */
  abort(): Promise<void>;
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
      console.warn('Private disk storage unavailable, using memory instead.', error);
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

  async createSink(id: string): Promise<IncomingSink> {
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
    console.warn('Could not clean up old incoming files.', error);
  }
}

export class MemoryStorage implements IncomingStorage {
  readonly mode = 'memory';

  constructor(readonly maxFileBytes: number = TRANSFER.maxFileBytesMemory) {}

  hasSpaceFor(): Promise<boolean> {
    return Promise.resolve(true);
  }

  createSink(): Promise<IncomingSink> {
    let parts: Blob[] = [];
    return Promise.resolve({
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
    });
  }

  remove(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}

export function storageError(cause: unknown): AppError {
  return new AppError('storage', 'The file could not be saved in this browser. It may be out of storage space.', { cause });
}
