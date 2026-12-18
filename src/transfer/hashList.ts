import { concatBytes, utf8 } from '../lib/bytes';
import { sha256 } from '../lib/hash';

/**
 * File integrity: SHA-256 hash list.
 *
 * Web Crypto cannot hash a stream incrementally, and loading a multi-gigabyte
 * file into memory to hash it is not acceptable. So each chunk is hashed with
 * SHA-256 as it is read (sender) or stored (receiver), and the file's
 * integrity value is SHA-256 over the file size and all chunk hashes in
 * order — the same "piece hash" approach BitTorrent uses.
 *
 * Any changed, missing, reordered or extra byte changes the root.
 */
const ROOT_LABEL = utf8('p2p-drive/v1/file-hash-list');

export class ChunkHashList {
  private readonly digests: Uint8Array<ArrayBuffer>;
  private count = 0;

  constructor(
    private readonly fileSize: number,
    private readonly expectedChunks: number,
  ) {
    this.digests = new Uint8Array(expectedChunks * 32);
  }

  get added(): number {
    return this.count;
  }

  /** Chunks must be added strictly in order. */
  async add(chunk: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.count >= this.expectedChunks) throw new Error('More chunks than announced');
    const digest = await sha256(chunk);
    this.digests.set(digest, this.count * 32);
    this.count++;
  }

  async root(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.count !== this.expectedChunks) throw new Error('Hash list incomplete');
    const size = new Uint8Array(8);
    new DataView(size.buffer).setBigUint64(0, BigInt(this.fileSize));
    return sha256(concatBytes(ROOT_LABEL, size, this.digests));
  }
}
