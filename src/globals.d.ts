/** Public relays used as meeting points for short codes. Set at build time in vite.config.ts. */
declare const __RELAYS__: readonly string[];
declare const __TURN_SERVICE__: { readonly iceServers: readonly { urls: string; username: string; credential: string }[] } | null;
