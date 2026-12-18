import { describe, expect, it } from 'vitest';
import { deriveRoomKeys, formatShortCode, generateShortCode, normalizeShortCode, openText, sealText } from '../signaling/shortCode';

describe('short codes', () => {
  it('generates 8 unambiguous characters with no repeats in practice', () => {
    const codes = new Set(Array.from({ length: 2000 }, () => generateShortCode()));
    expect(codes.size).toBe(2000);
    for (const code of codes) expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
  });

  it('accepts what people actually type', () => {
    expect(normalizeShortCode('k7m2-9qxa')).toBe('K7M29QXA');
    expect(normalizeShortCode(' K7M2 9QXA ')).toBe('K7M29QXA');
    // O is read as zero, I and L as one.
    expect(normalizeShortCode('OOII-LLAB')).toBe('001111AB');
    expect(normalizeShortCode('K7M2-9QX')).toBeNull();
    expect(normalizeShortCode('K7M2-9QXU')).toBeNull(); // U is not in the alphabet
    expect(normalizeShortCode('P2PD1.abcdefgh')).toBeNull();
    expect(formatShortCode('K7M29QXA')).toBe('K7M2-9QXA');
  });

  it('derives the same room for the same code and different rooms for different codes', async () => {
    const a1 = await deriveRoomKeys('K7M29QXA');
    const a2 = await deriveRoomKeys('K7M29QXA');
    const b = await deriveRoomKeys('K7M29QXB');
    expect(a1.roomId).toMatch(/^[0-9a-f]{64}$/);
    expect(a1.roomId).toBe(a2.roomId);
    expect(b.roomId).not.toBe(a1.roomId);
    // The room id reveals nothing obvious about the code.
    expect(a1.roomId.toUpperCase()).not.toContain('K7M29QXA');

    const sealed = await sealText(a1.inviteKey, a1.roomId, 'invite', 'P2PD1.hello');
    expect(sealed).not.toContain('hello');
    expect(await openText(a2.inviteKey, a2.roomId, 'invite', sealed)).toBe('P2PD1.hello');

    // Wrong code, wrong direction, wrong room, or any altered byte: all rejected.
    await expect(openText(b.inviteKey, a1.roomId, 'invite', sealed)).rejects.toMatchObject({ code: 'invalid-code' });
    await expect(openText(a1.responseKey, a1.roomId, 'response', sealed)).rejects.toMatchObject({ code: 'invalid-code' });
    await expect(openText(a1.inviteKey, b.roomId, 'invite', sealed)).rejects.toMatchObject({ code: 'invalid-code' });
    const flipped = sealed.slice(0, 30) + (sealed[30] === 'A' ? 'B' : 'A') + sealed.slice(31);
    await expect(openText(a1.inviteKey, a1.roomId, 'invite', flipped)).rejects.toMatchObject({ code: 'invalid-code' });
  });

  it('uses a fresh IV for every message', async () => {
    const keys = await deriveRoomKeys('22222222');
    const one = await sealText(keys.inviteKey, keys.roomId, 'invite', 'same');
    const two = await sealText(keys.inviteKey, keys.roomId, 'invite', 'same');
    expect(one).not.toBe(two);
  });
});
