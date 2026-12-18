# Signaling: how two browsers find each other

## The three stages

| Stage | What happens | Carried by |
|---|---|---|
| **Signaling** | The browsers exchange connection descriptions (SDP): encryption fingerprints, ICE credentials, network addresses. | Two text codes the people copy between them |
| **Peer connection** | ICE finds a network path between the browsers; DTLS sets up encryption on it. | The network, directly between the browsers (or via a TURN relay, if you set one up) |
| **Data transfer** | Control messages and file chunks flow over one WebRTC DataChannel. | The encrypted peer connection |

File contents never appear in signaling. Signaling codes never travel over the data channel.

## Why manual signaling

GitHub Pages serves static files only. It cannot run code, hold a WebSocket open, or pass a message from one visitor to another. Automatic peer discovery would need a separate signaling server. The project rules don't allow adding one without the owner's approval, so the app uses **manual, copy-and-paste signaling**:

1. **Invite code** (person A → person B). It holds the SDP offer with all ICE candidates (gathering finishes before the code is shown, so no trickle ICE is needed), a 256-bit random session id and a timestamp.
2. **Response code** (person B → person A). It holds the SDP answer and the same session id.

Format: `P2PD1.` + base64url(deflate-raw(JSON)). Codes are usually 600–1,500 characters.

### Validation of pasted codes

Every pasted code is checked before any part of it reaches `RTCPeerConnection` (`src/signaling/codec.ts`, `src/signaling/sdp.ts`):

- length cap (32 KiB) before decoding, and a 64 KiB cap on the decompressed size, which stops decompression bombs
- strict JSON schema: exact field set, types, version, 64-hex session id
- kind check: an invite pasted where a response belongs (or the reverse) gets a clear message
- session binding: a response must carry the session id of *this* invite
- expiry: invites expire after 15 minutes (with ±5 minutes tolerance for clock differences between devices)
- SDP sanity: printable ASCII only, exactly one `m=application … webrtc-datachannel` section, ICE credentials present, a valid SHA-256 DTLS fingerprint, and the correct `a=setup` role
- one use only: once an invite has a response applied, a second response is refused

## Limitations of manual signaling

- **Two copy-paste steps.** Both people need some other way to exchange text, such as a chat app or e-mail. QR codes are deliberately not used.
- **The codes reveal network addresses.** See [PRIVACY.md](PRIVACY.md).
- **The channel used for the codes is not trusted.** Someone who can change messages in that chat could swap the codes. This is why the safety-code check exists ([SECURITY.md](SECURITY.md)).
- **Reconnecting means new codes.** If the connection drops, ICE restarts would need another offer/answer exchange. The app does not hide this: it shows the connection as closed, and you create a new invite. Interrupted transfers are marked failed; they do not resume.
- **Timing.** The invite stays valid for 15 minutes. The person who joins also waits up to 15 minutes for the response to be pasted.

## Network reachability (STUN / TURN)

By default the app sets **no ICE servers at all**, so it contacts no third party. Browsers then offer only local addresses. Chrome, Edge and Safari hide these behind random `.local` mDNS names. This works when both devices are on the same network.

For devices on different networks, each person can choose in **Network settings**:

- **Google public STUN** (`stun:stun.l.google.com:19302`), off unless ticked. It tells each browser its public address, which is enough for many home networks.
- **Your own STUN or TURN server**: a URL, plus a username and password for TURN (kept in memory only). TURN relays the encrypted traffic when no direct path exists, for example with symmetric NAT or strict corporate firewalls. With TURN, **Relay only** hides each person's IP address from the other.

## Short codes (rendezvous server)

Reading 700 characters aloud is impossible, so the app can also use **8-character short codes** such as `K7M2-9QXA`. A short code can't carry the connection data itself, so a small **rendezvous server** (`server/`, deployed separately on Deno Deploy) holds that data for a few minutes. The owner approved this server on 2026-12-19. It is optional: a build without `VITE_RENDEZVOUS_URL` uses long codes only.

### Flow

1. Person A clicks **Create invite**. Their browser:
   - prepares the long invite code as before;
   - picks a random short code;
   - derives a room id and two AES-256-GCM keys from the short code;
   - uploads the **encrypted** invite under the room id.
2. Person A says the short code out loud or types it into a message.
3. Person B types it under **Join with a code**. Their browser:
   - derives the same room id and keys;
   - claims the room (a room can be claimed only once), then downloads and decrypts the invite;
   - creates its response and uploads it, encrypted.
4. Person A's browser checks for the response every 1.5 seconds. When it arrives, the browser decrypts and applies it automatically, and the server deletes the room.
5. The connection opens directly between the browsers, and both people compare the safety code as before.

The long codes are still there under **"Short code not working? Use a long code instead"**. The app switches to them automatically if the server can't be reached.

### Short-code format and cryptography

- 8 characters from the Crockford base32 alphabet (no I, L, O, U); typing `O` counts as `0` and `I`/`L` as `1`. 40 random bits.
- PBKDF2-SHA-256 with 600,000 iterations turns the code into a master key. HKDF-SHA-256 then derives:
  - the room id (the only thing the server sees in place of the code),
  - the invite key,
  - the response key.
- Payloads are AES-256-GCM with random 96-bit IVs. The room id and direction are bound as associated data, so a payload can't be moved to another room or direction.
- Owner and claimer prove themselves with random 256-bit tokens; the server stores only their SHA-256 hashes.

### Server rules (`server/app.ts`)

- Each room lives at most 15 minutes, can be claimed once, takes one response, and is deleted when the response is collected or when the inviter cancels or connects.
- Only the app's own web origin may call the API (CORS allowlist). Bodies are capped at 64 KiB and checked against exact schemas.
- **Rate limits** per client per minute: 10 room creations, 15 claims, 90 polls. Clients are keyed by a SHA-256 of the IP address with a random daily salt, and those keys expire after 2 minutes.
- No request logging, no cookies, `Cache-Control: no-store`.

### Guessing a code

There are 2^40 (about 1.1 trillion) codes, at most a few hundred are active at once, and claims are limited to 15 per minute per address. An online guesser would need on the order of millions of years of attempts to hit one. If someone did claim a code first, the real person would see "already used", and the stranger would still have to pass the safety-code check.

## What fully automatic discovery would need

Short codes still need one person to tell the other a code. Finding nearby devices with no code at all would need a different design (for example a shared "room" both people join, or local-network discovery), which browsers don't support without a server. It is not planned.

A **TURN server** (for example coturn) is still not included. It is needed only on networks where direct connections fail.
