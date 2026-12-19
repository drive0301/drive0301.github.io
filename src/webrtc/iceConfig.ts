import { PUBLIC_STUN_SERVER, SETTINGS_STORAGE_KEY } from '../config';

/**
 * Network settings decide which ICE servers the browser may contact.
 *
 * Default: the public STUN server is ON, because the owner requires
 * connections across networks and countries, which are impossible without
 * one. The STUN server learns each device's public IP address, never codes
 * or files. Turning it off limits connections to the same local network.
 */
export interface NetworkSettings {
  /** Ask the public STUN server named in config.ts for this device's public address. */
  usePublicStun: boolean;
  /** A STUN or TURN server the user runs or trusts. Empty string = none. */
  customServerUrl: string;
  /** TURN username. Kept in memory only, never saved. */
  customUsername: string;
  /** TURN password. Kept in memory only, never saved. */
  customCredential: string;
  /** Only use the TURN relay, so the other person never sees this device's IP address. */
  relayOnly: boolean;
}

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  usePublicStun: true,
  customServerUrl: '',
  customUsername: '',
  customCredential: '',
  relayOnly: false,
};

const ICE_URL = /^(stun|stuns|turn|turns):[A-Za-z0-9.\-[\]:]+(\?transport=(udp|tcp))?$/;

export function isTurnUrl(url: string): boolean {
  return /^turns?:/.test(url.trim());
}

/** Returns a user-facing problem with the settings, or null if they are usable. */
export function validateNetworkSettings(settings: NetworkSettings): string | null {
  const url = settings.customServerUrl.trim();
  if (url.length > 0) {
    if (url.length > 255 || !ICE_URL.test(url)) {
      return 'Server address must look like stun:host:port or turn:host:port.';
    }
    if (isTurnUrl(url) && (settings.customUsername.length === 0 || settings.customCredential.length === 0)) {
      return 'A TURN server needs a username and password.';
    }
  }
  if (settings.relayOnly && !isTurnUrl(url)) {
    return '“Relay only” needs a TURN server.';
  }
  return null;
}

export function buildRtcConfiguration(settings: NetworkSettings): RTCConfiguration {
  const iceServers: RTCIceServer[] = [];
  if (settings.usePublicStun && !settings.relayOnly) iceServers.push({ urls: PUBLIC_STUN_SERVER.url });
  const url = settings.customServerUrl.trim();
  if (url.length > 0) {
    iceServers.push(
      isTurnUrl(url) ? { urls: url, username: settings.customUsername, credential: settings.customCredential } : { urls: url },
    );
  }
  return {
    iceServers,
    iceTransportPolicy: settings.relayOnly ? 'relay' : 'all',
    bundlePolicy: 'max-bundle',
    // Do not pre-gather candidates before they are needed.
    iceCandidatePoolSize: 0,
  };
}

/** Only non-secret choices are saved. TURN usernames and passwords never touch storage. */
export function loadNetworkSettings(): NetworkSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NETWORK_SETTINGS };
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== 'object' || value === null) return { ...DEFAULT_NETWORK_SETTINGS };
    const record = value as Record<string, unknown>;
    return {
      ...DEFAULT_NETWORK_SETTINGS,
      usePublicStun: typeof record.usePublicStun === 'boolean' ? record.usePublicStun : DEFAULT_NETWORK_SETTINGS.usePublicStun,
      customServerUrl: typeof record.customServerUrl === 'string' && record.customServerUrl.length <= 255 ? record.customServerUrl : '',
    };
  } catch {
    return { ...DEFAULT_NETWORK_SETTINGS };
  }
}

export function saveNetworkSettings(settings: NetworkSettings): void {
  try {
    if (settings.usePublicStun === DEFAULT_NETWORK_SETTINGS.usePublicStun && settings.customServerUrl.trim() === '') {
      localStorage.removeItem(SETTINGS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ usePublicStun: settings.usePublicStun, customServerUrl: settings.customServerUrl.trim() }),
    );
  } catch {
    // Storage may be disabled (private mode); settings then last for this visit only.
  }
}

/** Forget the saved network settings (panic button). */
export function clearSavedSettings(): void {
  try {
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
  } catch {
    /* storage blocked; nothing saved */
  }
}
