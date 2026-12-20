import { describe, expect, it } from 'vitest';
import { buildRtcConfiguration, DEFAULT_NETWORK_SETTINGS, type NetworkSettings } from '../webrtc/iceConfig';
import { parseTurnServers } from '../webrtc/turnList';

const auth = { username: 'u1', credential: 'p1' };
const METERED = [
  { urls: 'stun:stun.relay.metered.ca:80' },
  { urls: 'turn:global.relay.metered.ca:80', ...auth },
  { urls: 'turn:global.relay.metered.ca:80?transport=tcp', ...auth },
  { urls: 'turn:global.relay.metered.ca:443', ...auth },
  { urls: 'turn:global.relay.metered.ca:443?transport=tcp', ...auth },
];

describe('built-in relay list', () => {
  it('keeps only the TURN entries', () => {
    const servers = parseTurnServers(METERED);
    expect(servers.map((s) => s.urls)).toEqual([
      'turn:global.relay.metered.ca:80',
      'turn:global.relay.metered.ca:80?transport=tcp',
      'turn:global.relay.metered.ca:443',
      'turn:global.relay.metered.ca:443?transport=tcp',
    ]);
    for (const s of servers) expect(s).toMatchObject(auth);
  });

  it('drops anything unexpected', () => {
    expect(parseTurnServers({ urls: 'turn:x' })).toEqual([]);
    expect(parseTurnServers(null)).toEqual([]);
    expect(parseTurnServers(new Array(13).fill(METERED[1]))).toEqual([]);
    expect(
      parseTurnServers([
        { urls: 'javascript:alert(1)', ...auth },
        { urls: 'turn:evil host:80', ...auth },
        { urls: ['turn:a.example:80'], ...auth },
        { urls: 'turn:a.example:80' },
        { urls: 'turn:a.example:80', username: '', credential: 'p' },
        { urls: 'turn:a.example:80', username: 'u', credential: 'x'.repeat(300) },
        'turn:a.example:80',
      ]),
    ).toEqual([]);
  });
});

describe('ICE settings with the built-in relay', () => {
  const relay = parseTurnServers(METERED);
  const settings = (patch: Partial<NetworkSettings>): NetworkSettings => ({ ...DEFAULT_NETWORK_SETTINGS, ...patch });

  it('Private route off: STUN plus the relay as a fallback, direct routes allowed', () => {
    const c = buildRtcConfiguration(settings({ privateRoute: false }), relay);
    expect(c.iceTransportPolicy).toBe('all');
    expect(c.iceServers?.[0]?.urls).toBe('stun:stun.l.google.com:19302');
    expect(c.iceServers).toHaveLength(1 + relay.length);
  });

  it('Private route: relay only and no STUN, so the IP address never appears', () => {
    const c = buildRtcConfiguration(settings({ privateRoute: true }), relay);
    expect(c.iceTransportPolicy).toBe('relay');
    expect(c.iceServers?.every((s) => String(s.urls).startsWith('turn'))).toBe(true);
  });

  it('relay switched off: no relay servers', () => {
    const c = buildRtcConfiguration(settings({ useBuiltInRelay: false, privateRoute: false }), relay);
    expect(c.iceServers?.map((s) => s.urls)).toEqual(['stun:stun.l.google.com:19302']);
  });
});
