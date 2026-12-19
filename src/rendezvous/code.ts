import { AppError } from '../lib/errors';

/**
 * Short connection codes, e.g. "K7M2-9QXA": 8 characters from 29 symbols
 * (about 39 bits). Characters that are easy to confuse when read aloud or
 * typed (0/O, 1/I/L, U/V) are not used.
 *
 * The code is a meeting-place name and an encryption key for the meeting
 * messages; it is NOT what protects the connection from a man in the middle.
 * That is the 8-digit safety number both people compare (src/auth/).
 */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTWXYZ';
export const CODE_LENGTH = 8;

export function generateShortCode(): string {
  const out: string[] = [];
  const n = CODE_ALPHABET.length;
  const limit = Math.floor(256 / n) * n; // reject biased bytes
  while (out.length < CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const b of bytes) {
      if (b < limit && out.length < CODE_LENGTH) out.push(CODE_ALPHABET[b % n]!);
    }
  }
  return out.join('');
}

/** "K7M29QXA" → "K7M2-9QXA" */
export function formatShortCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Accepts what a person might type (spaces, dashes, lower case). Throws a friendly error if it can't be a code. */
export function normalizeShortCode(input: string): string {
  const cleaned = input.toUpperCase().replace(/[\s\-–—_.]/g, '');
  if (cleaned.length === 0) throw new AppError('invalid-code', 'Type the 8-character code the other person told you.');
  if (cleaned.length !== CODE_LENGTH) {
    throw new AppError('invalid-code', `A code has exactly ${CODE_LENGTH} characters (like K7M2-9QXA). This one has ${cleaned.length}.`);
  }
  for (const ch of cleaned) {
    if (!CODE_ALPHABET.includes(ch)) {
      const hint = '0O1ILUV'.includes(ch) ? ` Codes never use 0, O, 1, I, L, U or V, so check that character again.` : '';
      throw new AppError('invalid-code', `“${ch}” can’t be part of a code.${hint}`);
    }
  }
  return cleaned;
}
