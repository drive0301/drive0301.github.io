import { SIGNALING } from '../config';
import { AppError } from '../lib/errors';

/**
 * Light structural checks on SDP received from a pasted code. The browser
 * does the real parsing; these checks reject anything that is not a plain
 * data-channel-only description before it reaches the WebRTC stack.
 */
export function assertDataChannelSdp(sdp: string, role: 'offer' | 'answer'): void {
  const invalid = (reason: string) =>
    new AppError('invalid-code', 'This code does not contain a valid connection description.', {
      cause: new Error(reason),
    });

  if (sdp.length === 0 || sdp.length > SIGNALING.maxSdpChars) throw invalid('SDP length');
  if (!sdp.startsWith('v=0\r\n')) throw invalid('SDP must start with v=0');
  // SDP is ASCII text with CRLF line endings. Reject control characters and non-ASCII.
  if (/[^\x20-\x7e\r\n]/.test(sdp)) throw invalid('SDP contains unexpected characters');

  const lines = sdp.split('\r\n').filter((line) => line.length > 0);
  if (lines.some((line) => !/^[a-z]=/.test(line))) throw invalid('Malformed SDP line');

  const media = lines.filter((line) => line.startsWith('m='));
  if (media.length !== 1 || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0]!)) {
    throw invalid('Expected exactly one data-channel media section');
  }
  if (!lines.some((line) => line.startsWith('a=ice-ufrag:'))) throw invalid('Missing ICE username');
  if (!lines.some((line) => line.startsWith('a=ice-pwd:'))) throw invalid('Missing ICE password');

  const setup = lines.find((line) => line.startsWith('a=setup:'));
  if (role === 'offer' && setup !== 'a=setup:actpass') throw invalid('Offer must use setup:actpass');
  if (role === 'answer' && setup !== 'a=setup:active' && setup !== 'a=setup:passive') {
    throw invalid('Answer must use setup:active or setup:passive');
  }

  if (extractFingerprints(sdp).length === 0) throw invalid('Missing SHA-256 DTLS fingerprint');
}

/**
 * Returns the DTLS certificate fingerprints in an SDP, normalised as
 * "sha-256 AB:CD:..." and sorted. Browsers refuse a DTLS handshake whose
 * certificate does not match these fingerprints, so binding the safety code
 * to them binds it to the encrypted connection that is actually in use.
 */
export function extractFingerprints(sdp: string): string[] {
  const found = new Set<string>();
  for (const line of sdp.split(/\r?\n/)) {
    const match = /^a=fingerprint:(\S+) ([0-9A-Fa-f:]+)$/.exec(line.trim());
    if (!match) continue;
    const algorithm = match[1]!.toLowerCase();
    const value = match[2]!.toUpperCase();
    if (algorithm === 'sha-256' && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value)) {
      found.add(`${algorithm} ${value}`);
    }
  }
  return [...found].sort();
}
