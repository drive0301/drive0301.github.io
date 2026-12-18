/**
 * Errors shown to users. The message must never contain secrets such as
 * signaling codes, nonces, SDP or ICE credentials. Technical detail can go in
 * `cause` (which is never rendered) for debugging in the developer console.
 */
export type ErrorCode =
  | 'unsupported-browser'
  | 'invalid-code'
  | 'expired-code'
  | 'wrong-code-type'
  | 'session-mismatch'
  | 'ice-gathering'
  | 'connection-failed'
  | 'connection-timeout'
  | 'auth-failed'
  | 'auth-rejected'
  | 'protocol-violation'
  | 'limit-exceeded'
  | 'storage'
  | 'integrity'
  | 'cancelled'
  | 'disconnected'
  | 'internal';

export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, userMessage: string, options?: { cause?: unknown }) {
    super(userMessage, options);
    this.name = 'AppError';
    this.code = code;
  }
}

/** Turn any thrown value into a safe, user-facing message. */
export function userMessage(error: unknown): string {
  if (error instanceof AppError) return error.message;
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return 'The browser ran out of storage space for this file.';
  }
  if (error instanceof DOMException && error.name === 'NotReadableError') {
    return 'The file could not be read. It may have been moved or changed while sending.';
  }
  return 'Something went wrong. Please try again.';
}
