/**
 * Reads WebRTC statistics to tell the user, honestly, how the connection is
 * carried: directly on the local network, directly across networks (address
 * found with STUN), or through a TURN relay. Also reports DTLS details where
 * the browser exposes them.
 */
export type RouteKind = 'local' | 'internet' | 'relay' | 'unknown';

export interface RouteInfo {
  kind: RouteKind;
  protocol: string | null;
  dtlsState: string | null;
  tlsVersion: string | null;
  dtlsCipher: string | null;
}

type Stat = Record<string, unknown> & { type: string; id: string };

export function readRouteInfo(report: RTCStatsReport): RouteInfo {
  const stats = new Map<string, Stat>();
  report.forEach((value: Stat) => stats.set(value.id, value));

  const transport = [...stats.values()].find((s) => s.type === 'transport');
  let pair: Stat | undefined;
  const selectedId = transport?.selectedCandidatePairId;
  if (typeof selectedId === 'string') pair = stats.get(selectedId);
  // Firefox marks the pair itself instead of reporting it on the transport.
  pair ??= [...stats.values()].find((s) => s.type === 'candidate-pair' && (s.selected === true || (s.nominated === true && s.state === 'succeeded')));

  const local = typeof pair?.localCandidateId === 'string' ? stats.get(pair.localCandidateId) : undefined;
  const remote = typeof pair?.remoteCandidateId === 'string' ? stats.get(pair.remoteCandidateId) : undefined;
  const localType = str(local?.candidateType);
  const remoteType = str(remote?.candidateType);

  let kind: RouteKind = 'unknown';
  if (localType === 'relay' || remoteType === 'relay') kind = 'relay';
  else if (localType === 'srflx' || remoteType === 'srflx') kind = 'internet';
  else if (localType !== null && remoteType !== null) kind = 'local';

  return {
    kind,
    protocol: str(local?.protocol),
    dtlsState: str(transport?.dtlsState),
    tlsVersion: str(transport?.tlsVersion),
    dtlsCipher: str(transport?.dtlsCipher),
  };
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
