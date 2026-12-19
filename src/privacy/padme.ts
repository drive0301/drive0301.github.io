/**
 * Padmé padding (Nikitin et al., "Reducing Metadata Leakage from Encrypted
 * Files and Communication with PURBs", PETS 2019).
 *
 * Rounds a length up so that only O(log log L) bits of it are revealed, with
 * at most about 12% overhead. Applied here to the number of chunks in a file:
 * on the wire every chunk is the same size, and filler chunks bring the count
 * up to padme(count), so an observer learns only a coarse size bucket.
 */
export function padme(length: number): number {
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('padme: invalid length');
  if (length < 2) return length;
  const e = Math.floor(Math.log2(length));
  const s = Math.floor(Math.log2(e)) + 1;
  const lastBits = e - s;
  const step = 2 ** lastBits;
  return Math.ceil(length / step) * step;
}

/** Filler chunks to add after `chunks` real chunks. */
export function paddingChunks(chunks: number): number {
  return padme(chunks) - chunks;
}
