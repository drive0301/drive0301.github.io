# Signaling: how two browsers find each other

## The three stages

| Stage | What happens | Carried by |
|---|---|---|
| **Signaling** | The browsers exchange connection descriptions (SDP): encryption fingerprints, ICE credentials, network addresses. | **Short code:** encrypted messages through public meeting points (Nostr relays). **Long codes:** two text codes the people copy between them. |
| **Peer connection** | ICE finds a network path between the browsers; DTLS sets up encryption on it. | The network, directly between the browsers (or via a TURN relay, if you set one up) |
| **Data transfer** | Control messages and file chunks flow over one WebRTC DataChannel. | The encrypted peer connection |

File contents never appear in signaling. Signaling never travels over the data channel.

## Short codes (default)

The owner asked for a code of at most 8–10 characters that can be read out on a phone call. Two browsers can't find each other by such a short code alone; something on the internet has to introduce them. After the owner approved it on 2026-12-20, the app uses **public Nostr relays** as meeting points. These are servers anyone can use, run by volunteers and companies, with no account and no setup. The project runs no server of its own.

### How it works

1. Person A presses **Create code**. The browser picks 8 random characters from `23456789ABCDEFGHJKMNPQRSTWXYZ` (29 symbols, about 39 bits; no 0/O, 1/I/L, U/V), shown as `K7M2-9QXA`.
2. From the code it derives, with PBKDF2-SHA-256 (300,000 iterations) and then HKDF-SHA-256:
   - a **meeting-place id** (64 hex characters) that the relays see, and
   - an **AES-256-GCM key** for the meeting messages, which the relays never see.
3. A tells B the code (call, chat, in person). B types it.
4. Through the relays:
   - B sends **join** (repeated every 2.5 s until answered),
   - A replies with **offer**, which carries the same invite the long-code mode uses,
   - B replies with **answer**, which carries the response, repeated every 3 s until the connection opens.
5. Both browsers stop using the relays as soon as the direct connection opens. The 8-digit **safety number** check then runs exactly as in long-code mode ([SECURITY.md](SECURITY.md)).

### What goes to the relays

Each message is a Nostr event (`src/rendezvous/relayPool.ts`):

- `kind` 21059, which relays treat as "ephemeral" (forward, don't store), but see below.
- tags: `["x", <meeting-place id>]` and `["expiration", <now + 10 min>]`.
- `content`: base64url(AES-256-GCM(message)). Every message is padded to the same size, so a relay can't tell a join from an offer.
- signed with a **brand-new key for every single message** (BIP-340 Schnorr, `@noble/curves`), so the events are not linked to a device or to each other by key.

The message inside is validated strictly (`src/rendezvous/crypto.ts`). Exact fields, the right sender for each type, size caps. Anything else is ignored, and then the invite/response go through the same validation as pasted long codes.

### Relays used

Set in `vite.config.ts`. Tested from Pakistan on 2026-12-20 (each accepted and forwarded a test event within about 0.4 s):

`nos.lol`, `relay.primal.net`, `nostr.mom`, `relay.snort.social`, `offchain.pub`, `relay.nostr.net`, `nostr.oxtr.dev`, `nostr.data.haus`, `nostr.bitcoiner.social`, `relay.damus.io`

The app connects to all of them at once, so it keeps working if several are down or blocked. A relay that drops the connection is reconnected after 2 s, 4 s … up to 30 s. If none can be reached within 12 seconds, the app says so and suggests long codes.

**What we found when testing:** most of these relays **keep** the events for some time and **ignore the expiration tag**. That is why the content is encrypted and the id is derived with a slow hash: a stored event is useless without the code. See [PRIVACY.md](PRIVACY.md) for what a relay operator can still see.

### Limits

- Codes work **once**. After the first answer is accepted, the host ignores any other.
- Codes expire after **10 minutes**.
- The person who types the code waits up to 90 seconds for the other device; then the app explains what to check.
- The code is a meeting place, **not** the security check. Someone who guessed a code in those 10 minutes could try to connect, but would show a different safety number.

## Long codes (fallback, no meeting point)

**Use long codes instead** on the start screen. Nothing goes to any relay:

1. **Invite code** (person A → person B). It holds the SDP offer with all ICE candidates (gathering finishes before the code is shown, so no trickle ICE is needed), a 256-bit random session id and a timestamp.
2. **Response code** (person B → person A). It holds the SDP answer and the same session id.

Format: `P2PD1.` + base64url(deflate-raw(JSON)). Codes are usually 600–1,500 characters.

### Validation of codes

Every invite and response is checked before any part of it reaches `RTCPeerConnection` (`src/signaling/codec.ts`, `src/signaling/sdp.ts`). This applies both to pasted codes and to codes arriving through the meeting points:

- length cap (32 KiB) before decoding, and a 64 KiB cap on the decompressed size, which stops decompression bombs
- strict JSON schema: exact field set, types, version, 64-hex session id
- kind check: an invite pasted where a response belongs (or the reverse) gets a clear message
- session binding: a response must carry the session id of *this* invite
- expiry: invites expire after 15 minutes (with ±5 minutes tolerance for clock differences between devices)
- SDP sanity: printable ASCII only, exactly one `m=application … webrtc-datachannel` section, ICE credentials present, a valid SHA-256 DTLS fingerprint, and the correct `a=setup` role
- one use only: once an invite has a response applied, a second response is refused

## Network reachability (STUN / TURN)

**STUN is on by default** (`stun:stun.l.google.com:19302`) because the owner needs connections between different networks and countries. These are impossible without it. STUN tells each browser its public address. Turning it off in **Network settings** keeps connections to the same local network.

STUN is enough for most home and mobile networks. It is **not** enough when one side is behind a very strict firewall or a "symmetric" NAT (some offices, schools and mobile carriers). Then only a **TURN relay** helps: it passes the encrypted traffic between the two devices.

**Built-in relay (ExpressTURN free plan, approved by the owner on 2026-12-20).** `turn-service.json` holds the relay's TURN-only username and password (`turn:free.expressturn.com:3478`, UDP and TCP); an empty list switches the feature off. They are built into the page, so the browser never contacts the relay company's website, only the relay itself. ExpressTURN says its free plan allows 1 TB a month.

**Tested on 2026-12-20 from this network:** ExpressTURN and Metered Open Relay were both tried. Both drop traffic that comes in bursts, after which the data channel almost stops for a minute or more. Sent at a steady pace, ExpressTURN carried 1.13 MiB/s (it stalled at 2.4 MiB/s); Metered carried 0.39 MiB/s and stalled at 1.2 MiB/s. ExpressTURN was chosen. When the route goes through the relay, the app therefore sends at a steady 1,000 KiB/s (`PRIVACY.relayBytesPerSecond`). ExpressTURN answered only on port 3478, so a network that blocks that port can't use it.

- **Default:** the relay is a fallback. ICE tries direct routes first and uses the relay only when they fail.
- **Private route:** relay only (`iceTransportPolicy: 'relay'`), no STUN. The connection description then holds only the relay's address, so the other person never learns this device's IP address. If the relay can't be reached, the app refuses to connect instead of falling back to a direct connection.

You can also enter your own STUN or TURN server in Network settings. With your own TURN, **Relay only** works like Private route.
