import { TRANSFER } from '../config';
import { AppError } from '../lib/errors';

/**
 * Binary chunk frame:
 *
 *   offset 0  uint32 big-endian  transfer handle (announced in file-offer)
 *   offset 4  uint32 big-endian  chunk index (0-based)
 *   offset 8  …                  chunk payload
 */
export interface ChunkFrame {
  handle: number;
  index: number;
  payload: Uint8Array<ArrayBuffer>;
}

export function encodeFrame(handle: number, index: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(TRANSFER.frameHeaderBytes + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, handle);
  view.setUint32(4, index);
  frame.set(payload, TRANSFER.frameHeaderBytes);
  return frame;
}

export function decodeFrame(buffer: ArrayBuffer): ChunkFrame {
  if (buffer.byteLength < TRANSFER.frameHeaderBytes) {
    throw new AppError('protocol-violation', 'The other device sent invalid data, so the connection was closed.', {
      cause: new Error('Frame shorter than header'),
    });
  }
  const view = new DataView(buffer);
  return {
    handle: view.getUint32(0),
    index: view.getUint32(4),
    payload: new Uint8Array(buffer, TRANSFER.frameHeaderBytes),
  };
}
