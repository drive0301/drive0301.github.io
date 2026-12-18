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

## What automatic discovery would need

To connect people without copy-paste, you would add one of:

- **A small signaling server**: a WebSocket or HTTP relay that forwards the two codes between browsers that share a short room id. It never sees file contents. It could run on any VPS, or on a serverless platform with WebSockets.
- **A TURN server** (for example coturn) for networks where direct connections fail. This is separate from signaling.

Neither is included. Both are third-party or self-hosted infrastructure that needs the owner's approval. The protocol is ready for them: a signaling server would carry the same invite/response payloads, and the safety-code check would still be needed, because the server itself could act as a man in the middle.
