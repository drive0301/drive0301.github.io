import { describe, expect, it } from 'vitest';
import { MESSAGE_KIND, SEAL_OVERHEAD_BYTES, SecureChannel, sealedPlaintextLength } from '../auth/secureChannel';
import { utf8 } from '../lib/bytes';

async function aesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Two ends of one direction: what `sender` seals, `receiver` opens. */
async function pair(): Promise<{ sender: SecureChannel; receiver: SecureChannel; key: CryptoKey }> {
  const key = await aesKey();
  const other = await aesKey();
  return { sender: new SecureChannel(key, other), receiver: new SecureChannel(other, key), key };
}

const text = (data: Uint8Array) => new TextDecoder().decode(data);

describe('sealed channel (AES-256-GCM inside DTLS)', () => {
  it('round-trips control messages and file frames in order', async () => {
    const { sender, receiver } = await pair();
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
    const sealed = [await sender.seal(MESSAGE_KIND.control, utf8('{"t":"bye"}')), await sender.seal(MESSAGE_KIND.frame, bytes), await sender.seal(MESSAGE_KIND.frame, new Uint8Array(0))];
    const first = await receiver.open(sealed[0]!.buffer);
    expect(first.kind).toBe(MESSAGE_KIND.control);
    expect(text(first.data)).toBe('{"t":"bye"}');
    const second = await receiver.open(sealed[1]!.buffer);
    expect(second.kind).toBe(MESSAGE_KIND.frame);
    expect(second.data).toEqual(bytes);
    expect((await receiver.open(sealed[2]!.buffer)).data.length).toBe(0);
  });

  it('pads every message to a multiple of 256 bytes so exact lengths are hidden', async () => {
    const { sender } = await pair();
    const short = await sender.seal(MESSAGE_KIND.control, utf8('a.txt'));
    const longer = await sender.seal(MESSAGE_KIND.control, utf8('a-much-longer-file-name-than-before.txt'));
    expect(short.length).toBe(256 + 16);
    expect(longer.length).toBe(short.length);
    expect(sealedPlaintextLength(251)).toBe(256);
    expect(sealedPlaintextLength(252)).toBe(512);
    // The overhead constant covers the worst case.
    const worst = 252;
    expect(sealedPlaintextLength(worst) + 16 - worst).toBeLessThanOrEqual(SEAL_OVERHEAD_BYTES);
  });

  it('never repeats ciphertext for the same message (unique nonce per message)', async () => {
    const { sender } = await pair();
    const a = await sender.seal(MESSAGE_KIND.control, utf8('same'));
    const b = await sender.seal(MESSAGE_KIND.control, utf8('same'));
    expect(a).not.toEqual(b);
  });

  it('rejects a tampered message', async () => {
    const { sender, receiver } = await pair();
    const sealed = await sender.seal(MESSAGE_KIND.frame, utf8('file bytes'));
    sealed[3]! ^= 0x01;
    await expect(receiver.open(sealed.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('rejects a replayed message', async () => {
    const { sender, receiver } = await pair();
    const sealed = await sender.seal(MESSAGE_KIND.frame, utf8('once'));
    await receiver.open(sealed.slice().buffer);
    await expect(receiver.open(sealed.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('rejects reordered and dropped messages', async () => {
    const { sender, receiver } = await pair();
    await sender.seal(MESSAGE_KIND.frame, utf8('1')); // never delivered
    const second = await sender.seal(MESSAGE_KIND.frame, utf8('2'));
    await expect(receiver.open(second.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('rejects messages sealed with another key, and truncated messages', async () => {
    const { receiver } = await pair();
    const stranger = new SecureChannel(await aesKey(), await aesKey());
    const sealed = await stranger.seal(MESSAGE_KIND.control, utf8('hi'));
    await expect(receiver.open(sealed.buffer)).rejects.toMatchObject({ code: 'protocol-violation' });
    await expect(receiver.open(new ArrayBuffer(10))).rejects.toMatchObject({ code: 'protocol-violation' });
  });

  it('refuses to work after the keys are destroyed', async () => {
    const { sender, receiver } = await pair();
    const sealed = await sender.seal(MESSAGE_KIND.control, utf8('late'));
    sender.destroy();
    receiver.destroy();
    await expect(sender.seal(MESSAGE_KIND.control, utf8('x'))).rejects.toMatchObject({ code: 'disconnected' });
    await expect(receiver.open(sealed.buffer)).rejects.toMatchObject({ code: 'disconnected' });
  });
});
