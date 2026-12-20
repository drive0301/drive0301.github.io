import { TURN_SERVICE } from '../config';

/**
 * The built-in TURN relay (ExpressTURN free plan; a relay was approved by the
 * owner on 2026-12-20, and ExpressTURN was chosen over Metered as about 3x
 * faster in tests). Its TURN-only username and password come from
 * turn-service.json at build time, so the browser never has to contact
 * ExpressTURN's website: it only talks to the relay itself, and only through
 * WebRTC. Anyone can read these details from the page; the worst they can do
 * is use up the free monthly allowance.
 *
 * The relay only ever carries DTLS-encrypted WebRTC traffic, which inside is
 * AES-256-GCM encrypted again. It sees IP addresses and traffic volume.
 */
export function builtInRelayServers(): RTCIceServer[] {
  return TURN_SERVICE ? TURN_SERVICE.iceServers.map((s) => ({ ...s })) : [];
}
