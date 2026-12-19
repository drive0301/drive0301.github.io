import { describe, expect, it } from 'vitest';
import { readExifOrientation, stripMetadata } from '../privacy/stripMetadata';

const enc = (s: string) => new TextEncoder().encode(s);

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (payload.length + 2) >> 8;
  out[3] = (payload.length + 2) & 0xff;
  out.set(payload, 4);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Little-endian TIFF with Orientation and a GPS-ish ASCII tag holding a secret. */
function exifPayload(orientation: number): Uint8Array {
  const tiff = new Uint8Array(64);
  const v = new DataView(tiff.buffer);
  tiff.set(enc('II'), 0);
  v.setUint16(2, 42, true);
  v.setUint32(4, 8, true);
  v.setUint16(8, 2, true); // two entries
  // Orientation
  v.setUint16(10, 0x0112, true);
  v.setUint16(12, 3, true);
  v.setUint32(14, 1, true);
  v.setUint16(18, orientation, true);
  // Make (ASCII) pointing at a secret string
  v.setUint16(22, 0x010f, true);
  v.setUint16(24, 2, true);
  v.setUint32(26, 12, true);
  v.setUint32(30, 40, true);
  tiff.set(enc('GPS-SECRET!'), 40);
  return concat(enc('Exif\0\0'), tiff);
}

function jpeg(opts: { orientation?: number; trailer?: boolean; clean?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  parts.push(segment(0xe0, concat(enc('JFIF\0'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0]))));
  if (!opts.clean) {
    parts.push(segment(0xe1, exifPayload(opts.orientation ?? 6)));
    parts.push(segment(0xe1, enc('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS-SECRET!</x:xmpmeta>')));
    parts.push(segment(0xe2, enc('MPF\0GPS-SECRET!')));
    parts.push(segment(0xed, enc('Photoshop 3.0\0GPS-SECRET!')));
    parts.push(segment(0xfe, enc('comment GPS-SECRET!')));
  }
  parts.push(segment(0xe2, concat(enc('ICC_PROFILE\0'), new Uint8Array([1, 1, 9, 9]))));
  parts.push(segment(0xdb, new Uint8Array(65).fill(3))); // DQT
  parts.push(segment(0xc0, new Uint8Array([8, 0, 2, 0, 2, 1, 1, 0x11, 0]))); // SOF0
  parts.push(segment(0xc4, new Uint8Array(20).fill(5))); // DHT
  parts.push(segment(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0]))); // SOS
  // Entropy-coded data with a stuffed 0xFF and a restart marker.
  parts.push(new Uint8Array([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0x78]));
  parts.push(new Uint8Array([0xff, 0xd9])); // EOI
  if (opts.trailer) parts.push(enc('SAMSUNG-TRAILER GPS-SECRET!'));
  return concat(...parts);
}

async function bytesOf(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

const hasText = (b: Uint8Array, s: string) => new TextDecoder('latin1').decode(b).includes(s);

describe('photo metadata removal', () => {
  it('removes EXIF, XMP, IPTC, comments, extra images and trailers from a JPEG, keeping picture data byte for byte', async () => {
    const input = jpeg({ orientation: 6, trailer: true });
    expect(hasText(input, 'GPS-SECRET!')).toBe(true);
    const result = await stripMetadata(new File([input], 'photo.jpg', { type: 'image/jpeg' }));
    expect(result).toMatchObject({ cleaned: true, kind: 'jpeg' });
    const out = await bytesOf(result.file);
    expect(hasText(out, 'GPS-SECRET!')).toBe(false);
    expect(hasText(out, 'ICC_PROFILE')).toBe(true); // colour profile kept
    expect(result.file.name).toBe('photo.jpg');
    // Orientation survives in a minimal EXIF block right after APP0.
    const exifAt = hasText(out, 'Exif') ? new TextDecoder('latin1').decode(out).indexOf('Exif') : -1;
    expect(exifAt).toBeGreaterThan(0);
    expect(readExifOrientation(out.subarray(exifAt + 6))).toBe(6);
    // Everything from the start of scan to EOI is identical.
    const sos = (b: Uint8Array) => b.findIndex((v, i) => v === 0xff && b[i + 1] === 0xda);
    expect(out.subarray(sos(out))).toEqual(input.subarray(sos(input), input.length - 'SAMSUNG-TRAILER GPS-SECRET!'.length));
    expect(out[out.length - 2]).toBe(0xff);
    expect(out[out.length - 1]).toBe(0xd9);
  });

  it('adds no EXIF block when the photo was already upright', async () => {
    const out = await bytesOf((await stripMetadata(new File([jpeg({ orientation: 1 })], 'a.jpg'))).file);
    expect(hasText(out, 'Exif')).toBe(false);
  });

  it('leaves an already clean JPEG untouched', async () => {
    const file = new File([jpeg({ clean: true })], 'clean.jpg');
    const result = await stripMetadata(file);
    expect(result.cleaned).toBe(false);
    expect(result.file).toBe(file);
  });

  it('sends a malformed JPEG unchanged and does not claim it was cleaned', async () => {
    const broken = jpeg().slice(0, 30);
    const file = new File([broken], 'broken.jpg');
    const result = await stripMetadata(file);
    expect(result).toMatchObject({ cleaned: false, kind: 'jpeg' });
    expect(result.file).toBe(file);
  });

  it('removes text, EXIF and time chunks from a PNG and anything after IEND', async () => {
    const chunk = (type: string, data: Uint8Array) => {
      const out = new Uint8Array(12 + data.length);
      new DataView(out.buffer).setUint32(0, data.length);
      out.set(enc(type), 4);
      out.set(data, 8);
      return out; // CRC left as zero: not checked by the stripper
    };
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = chunk('IHDR', new Uint8Array(13).fill(1));
    const idat = chunk('IDAT', new Uint8Array([9, 8, 7, 6]));
    const iend = chunk('IEND', new Uint8Array(0));
    const input = concat(sig, ihdr, chunk('tEXt', enc('Author\0GPS-SECRET!')), chunk('eXIf', enc('GPS-SECRET!')), idat, chunk('tIME', new Uint8Array(7)), iend, enc('GPS-SECRET!'));
    const result = await stripMetadata(new File([input], 'a.png'));
    expect(result).toMatchObject({ cleaned: true, kind: 'png' });
    expect(await bytesOf(result.file)).toEqual(concat(sig, ihdr, idat, iend));
  });

  it('removes EXIF and XMP chunks from a WebP and clears their flags', async () => {
    const chunk = (type: string, data: Uint8Array) => {
      const padded = data.length % 2 ? concat(data, new Uint8Array(1)) : data;
      const out = new Uint8Array(8 + padded.length);
      out.set(enc(type), 0);
      new DataView(out.buffer).setUint32(4, data.length, true);
      out.set(padded, 8);
      return out;
    };
    const vp8x = chunk('VP8X', new Uint8Array([0x0c, 0, 0, 0, 1, 0, 0, 1, 0, 0]));
    const image = chunk('VP8 ', new Uint8Array([1, 2, 3, 4, 5]));
    const body = concat(enc('WEBP'), vp8x, image, chunk('EXIF', enc('GPS-SECRET!')), chunk('XMP ', enc('GPS-SECRET!')));
    const head = concat(enc('RIFF'), new Uint8Array(4));
    new DataView(head.buffer).setUint32(4, body.length, true);
    const result = await stripMetadata(new File([concat(head, body)], 'a.webp'));
    expect(result).toMatchObject({ cleaned: true, kind: 'webp' });
    const out = await bytesOf(result.file);
    expect(hasText(out, 'GPS-SECRET!')).toBe(false);
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8);
    expect(out[20]! & 0x0c).toBe(0); // VP8X flags cleared
  });

  it('does not touch other file types', async () => {
    const file = new File([enc('just some text, GPS-SECRET!')], 'notes.txt');
    const result = await stripMetadata(file);
    expect(result).toMatchObject({ cleaned: false, kind: null });
    expect(result.file).toBe(file);
  });
});
