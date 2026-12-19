/**
 * Removes hidden information from photos before they are sent: GPS location,
 * camera and phone model, dates, editing software, comments, thumbnails and
 * extra images hidden after the main picture.
 *
 * The picture data itself is copied byte for byte (no re-compression), so
 * quality is unchanged. Supported: JPEG, PNG and WebP, recognised by their
 * content, not their file name. Everything else is sent unchanged, and the UI
 * says so.
 *
 * JPEG orientation is the one EXIF value kept, in a minimal new EXIF block,
 * so photos still display the right way up.
 */

export interface StripResult {
  /** The file to send: a cleaned copy, or the original if nothing was changed. */
  readonly file: File;
  /** True if hidden information was found and removed. */
  readonly cleaned: boolean;
  /** Recognised image type, or null for files this cannot clean. */
  readonly kind: 'jpeg' | 'png' | 'webp' | null;
}

/** Photos larger than this are sent unchanged (they would be parsed in memory). */
export const MAX_STRIP_BYTES = 128 * 1024 * 1024;

export async function stripMetadata(file: File): Promise<StripResult> {
  const unchanged = (kind: StripResult['kind']): StripResult => ({ file, cleaned: false, kind });
  if (file.size < 12) return unchanged(null);
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const kind = sniff(head);
  if (!kind || file.size > MAX_STRIP_BYTES) return unchanged(kind);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let parts: BlobPart[] | null;
  try {
    parts = kind === 'jpeg' ? stripJpeg(bytes) : kind === 'png' ? stripPng(bytes) : stripWebp(bytes);
  } catch {
    // Malformed or unusual file: never risk sending something half-cleaned
    // that claims to be clean. Send the original and say it was not cleaned.
    return unchanged(kind);
  }
  if (!parts) return unchanged(kind);
  return { file: new File(parts, file.name, { type: file.type }), cleaned: true, kind };
}

function sniff(b: Uint8Array): StripResult['kind'] {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  return null;
}

class Malformed extends Error {}

function ascii(b: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = start; i < start + length && i < b.length; i++) out += String.fromCharCode(b[i]!);
  return out;
}

function u16be(b: Uint8Array, at: number): number {
  if (at + 2 > b.length) throw new Malformed();
  return (b[at]! << 8) | b[at + 1]!;
}

function u32be(b: Uint8Array, at: number): number {
  if (at + 4 > b.length) throw new Malformed();
  return ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
}

function u32le(b: Uint8Array, at: number): number {
  if (at + 4 > b.length) throw new Malformed();
  return b[at]! + (b[at + 1]! << 8) + (b[at + 2]! << 16) + ((b[at + 3]! << 24) >>> 0);
}

// ───────────────────────────── JPEG ─────────────────────────────

/** Returns the cleaned file as parts, or null if there was nothing to remove. */
export function stripJpeg(b: Uint8Array<ArrayBuffer>): BlobPart[] | null {
  const kept: Uint8Array<ArrayBuffer>[] = [b.subarray(0, 2)]; // SOI
  let orientation: number | null = null;
  let removed = false;
  let insertExifAt = 1; // after SOI, or after APP0 (JFIF must come first)
  let pos = 2;
  for (;;) {
    if (pos + 4 > b.length || b[pos] !== 0xff) throw new Malformed();
    let markerPos = pos;
    while (b[markerPos + 1] === 0xff) markerPos++; // fill bytes
    const marker = b[markerPos + 1]!;
    if (marker === 0xda) break; // start of scan: image data follows
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) throw new Malformed();
    const length = u16be(b, markerPos + 2);
    if (length < 2) throw new Malformed();
    const end = markerPos + 2 + length;
    if (end > b.length) throw new Malformed();
    const payload = b.subarray(markerPos + 4, end);
    const segment = b.subarray(pos, end);

    let keep: boolean;
    if (marker === 0xe0) {
      keep = true; // APP0 JFIF/JFXX
      if (kept.length === 1) insertExifAt = 2;
    } else if (marker === 0xe1) {
      keep = false; // APP1: EXIF (GPS, camera, dates, thumbnail) or XMP
      if (ascii(payload, 0, 6) === 'Exif\0\0' && orientation === null) orientation = readExifOrientation(payload.subarray(6));
    } else if (marker === 0xe2) {
      keep = ascii(payload, 0, 12) === 'ICC_PROFILE\0'; // colour profile only; drop MPF/FlashPix
    } else if (marker === 0xee) {
      keep = ascii(payload, 0, 5) === 'Adobe'; // needed to decode colours correctly
    } else if ((marker >= 0xe3 && marker <= 0xef) || marker === 0xfe) {
      keep = false; // other APPn blocks (IPTC, Photoshop, vendor data) and comments
    } else {
      keep = true; // tables and frame headers needed to decode the image
    }
    if (keep) kept.push(segment);
    else removed = true;
    pos = end;
  }

  // Image data runs to the first EOI marker. Anything after it (extra
  // pictures, phone-maker trailers) may carry metadata and is dropped.
  const eoi = findJpegEnd(b, pos);
  if (eoi + 2 < b.length) removed = true;
  if (!removed) return null;
  kept.push(b.subarray(pos, eoi + 2));
  if (orientation !== null && orientation !== 1) kept.splice(insertExifAt, 0, minimalExif(orientation));
  return kept;
}

/** Position of the EOI marker that ends the main image. */
function findJpegEnd(b: Uint8Array, from: number): number {
  for (let i = from; i + 1 < b.length; i++) {
    if (b[i] !== 0xff) continue;
    const next = b[i + 1]!;
    if (next === 0xd9) return i;
    if (next === 0x00 || next === 0xff || (next >= 0xd0 && next <= 0xd7)) continue; // stuffing, fill, restart
    // Another marker between progressive scans: skip its segment.
    if (i + 3 >= b.length) break;
    const length = u16be(b, i + 2);
    if (length < 2) throw new Malformed();
    i += 1 + length;
  }
  throw new Malformed();
}

/** Reads the orientation tag (0x0112) from a TIFF-structured EXIF block, or null. */
export function readExifOrientation(tiff: Uint8Array): number | null {
  try {
    const order = ascii(tiff, 0, 2);
    if (order !== 'II' && order !== 'MM') return null;
    const le = order === 'II';
    const u16 = (at: number) => {
      if (at + 2 > tiff.length) throw new Malformed();
      return le ? tiff[at]! | (tiff[at + 1]! << 8) : (tiff[at]! << 8) | tiff[at + 1]!;
    };
    const u32 = (at: number) => (le ? u32le(tiff, at) : u32be(tiff, at));
    if (u16(2) !== 42) return null;
    const ifd = u32(4);
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (u16(entry) === 0x0112 && u16(entry + 2) === 3) {
        const value = u16(entry + 8);
        return value >= 1 && value <= 8 ? value : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** A minimal EXIF APP1 segment holding only the orientation tag (big-endian TIFF). */
function minimalExif(orientation: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, // APP1, length 34
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // "MM", 42, IFD0 at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation SHORT
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
}

// ───────────────────────────── PNG ─────────────────────────────

/** Text, EXIF and timestamp chunks can carry location, names, software and dates. */
const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

export function stripPng(b: Uint8Array<ArrayBuffer>): BlobPart[] | null {
  const kept: Uint8Array<ArrayBuffer>[] = [b.subarray(0, 8)];
  let removed = false;
  let pos = 8;
  for (;;) {
    const length = u32be(b, pos);
    const type = ascii(b, pos + 4, 4);
    const end = pos + 12 + length;
    if (end > b.length || !/^[A-Za-z]{4}$/.test(type)) throw new Malformed();
    if (PNG_DROP.has(type)) removed = true;
    else kept.push(b.subarray(pos, end));
    pos = end;
    if (type === 'IEND') break;
  }
  if (pos < b.length) removed = true; // data after the end of the image
  return removed ? kept : null;
}

// ───────────────────────────── WebP ─────────────────────────────

export function stripWebp(b: Uint8Array<ArrayBuffer>): BlobPart[] | null {
  const riffEnd = 8 + u32le(b, 4);
  if (riffEnd > b.length || riffEnd < 12) throw new Malformed();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let removed = riffEnd < b.length;
  let pos = 12;
  while (pos < riffEnd) {
    const type = ascii(b, pos, 4);
    const size = u32le(b, pos + 4);
    const end = pos + 8 + size + (size % 2);
    if (end > riffEnd) throw new Malformed();
    if (type === 'EXIF' || type === 'XMP ') {
      removed = true;
    } else if (type === 'VP8X') {
      const copy = b.slice(pos, end);
      copy[8] = copy[8]! & ~(0x08 | 0x04); // clear the EXIF and XMP flags
      chunks.push(copy);
    } else {
      chunks.push(b.subarray(pos, end));
    }
    pos = end;
  }
  if (!removed) return null;
  const body = chunks.reduce((sum, c) => sum + c.length, 0);
  const header = new Uint8Array(12);
  header.set(b.subarray(0, 4), 0);
  new DataView(header.buffer).setUint32(4, 4 + body, true);
  header.set(b.subarray(8, 12), 8);
  return [header, ...chunks];
}
