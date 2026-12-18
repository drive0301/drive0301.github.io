import { TRANSFER } from '../config';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Make a file name received from the peer safe to show and to save.
 *
 * - removes path separators so a name cannot point outside the download folder
 * - removes control characters and Unicode direction overrides that can disguise
 *   an extension (for example "invoice" + U+202E + "txt.exe" displaying as "invoiceexe.txt")
 * - removes characters Windows does not allow and reserved device names
 * - limits the length while keeping the extension
 */
export function sanitizeFileName(raw: string): string {
  let name = raw
    .normalize('NFC')
    // C0/C1 control characters, bidi controls, zero-width and other invisible format characters
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');

  if (name.length === 0) name = 'file';
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;

  const max = TRANSFER.maxFileNameChars;
  // Count user-perceived characters so emoji and combined letters are never cut in half.
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const graphemes = (text: string) => Array.from(segmenter.segment(text), (s) => s.segment);
  if (graphemes(name).length > max) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    const base = graphemes(name.slice(0, name.length - ext.length))
      .slice(0, max - graphemes(ext).length)
      .join('');
    name = base + ext;
  }
  return name;
}

/** MIME types are shown as information only and never used to open a file. */
export function sanitizeMimeType(raw: string): string {
  const mime = raw.trim().toLowerCase();
  if (mime.length === 0 || mime.length > TRANSFER.maxMimeChars) return '';
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime) ? mime : '';
}
