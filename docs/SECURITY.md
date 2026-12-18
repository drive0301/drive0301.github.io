# Security design

## Threat model

| Threat | Defence |
|---|---|
| Eavesdropping on the network | WebRTC DTLS encrypts all DataChannel traffic. A fresh ECDSA P-256 certificate is made for every connection. |
| Someone tampers with the codes while they are copied (man in the middle) | **Safety-code check** (below). Transfers stay locked until both people confirm. |
| The short-code server is malicious or hacked | It holds only AES-GCM ciphertext under a hashed room id. It could refuse service or swap payloads, but a swap breaks decryption or is caught by the safety code. |
| Someone guesses a short code | 2^40 codes, 15-minute lifetime, one claim per code, 15 claims per minute per address. A successful guess still fails the safety-code check, and the real person sees "already used". |
| Someone else answers an invite | Each invite has a random 256-bit session id and accepts one response. Even then, a stranger who answers shows a different safety code, which the inviter will not confirm. |
| Malformed or malicious codes | Strict validation with size caps; see [SIGNALING.md](SIGNALING.md). |
| A connected peer sending malformed protocol messages | Exact-schema validation, a 8 KiB message cap, 200 messages/s rate limit; any violation closes the connection. |
| A peer trying to exhaust memory or disk | Per-file size limits, a storage quota check, a flow-control window enforced by the receiver, one incoming file at a time, and a cap on offers per connection. |
| Corrupted or altered file data | SHA-256 hash list verified before the file is offered for download. |
| Dangerous file names (path traversal, hidden extensions) | Names are sanitised. Received files are always downloaded as `application/octet-stream` and never opened or rendered by the page. |
| Script injection into the page | Strict Content Security Policy (no inline script, no third-party origins); React escapes all text. |

## Peer authentication: why DTLS is not enough

DTLS proves that you are talking to the holder of the certificate whose fingerprint appeared in the SDP you received. It does **not** prove who that is. If an attacker swapped both codes while they were being passed along, each side would complete DTLS with the attacker.

The app therefore runs a short-authentication-string protocol over the DTLS channel (`src/auth/`):

```
answerer → offerer   auth-commit  c = SHA-256(label ‖ nonceB)
offerer  → answerer  auth-nonce   nonceA                      (32 random bytes)
answerer → offerer   auth-reveal  nonceB                      (offerer checks the commitment)

safety code = first 48 bits of SHA-256(label ‖ session id ‖ offerer DTLS fingerprints
              ‖ answerer DTLS fingerprints ‖ nonceA ‖ nonceB)  mod 10^8   → "1234 5678"
```

(All fields are length-prefixed.)

- **Bound to the real connection:** the browser aborts DTLS if the peer's certificate does not match the fingerprint in the SDP. So the fingerprints in the code are the ones actually protecting the channel.
- **A man in the middle gets two different codes:** each half of the split connection has different fingerprints and nonces.
- **The attacker can't grind a match:** the answerer commits to its nonce before it sees the offerer's. In every half-connection, one of the two nonces that set the code is random and fixed in advance from the attacker's point of view. One attempt succeeds with probability 10⁻⁸, and each failed attempt is visible to the users.
- This is the commit-then-reveal idea used by ZRTP and Bluetooth numeric comparison. Only standard SHA-256 is used. No new cryptographic primitives.

**The people must compare the code over a different channel** from the one used for the codes: a phone or video call, or in person. The UI says so. Pressing **Codes match** sends `auth-confirm`. File messages and binary frames that arrive before *both* confirmations are a protocol violation and close the connection. **They don't match** sends `auth-reject` and closes both sides.

### Why there is no extra file encryption layer

With the fingerprints authenticated as above, DTLS already gives end-to-end authenticated encryption between the two browsers. A TURN relay, if used, sees ciphertext only. A second AES-GCM layer would add complexity and key-handling risk and protect against nothing more. If one is ever added, it must use Web Crypto AES-GCM with keys derived (HKDF) from an authenticated exchange.

## Short-code rendezvous

See [SIGNALING.md](SIGNALING.md#short-codes-rendezvous-server) for the full design. In short:

- The server never sees the short code or the connection data. It sees a room id derived with PBKDF2 (600,000 iterations) and HKDF, plus AES-256-GCM ciphertext.
- Someone holding the server's database could try to brute-force the room ids of rooms alive in the last 15 minutes. That costs 600,000 SHA-256 iterations per guess across 2^40 codes. Even if it succeeded, it would reveal only connection details (IP addresses, fingerprints), never files. Any attempt to sit in the middle would still change the safety code.
- The server code is in this repository (`server/`); anyone can check what it does.

## File integrity

`src/transfer/hashList.ts`. Web Crypto cannot hash a stream incrementally, and multi-gigabyte files must not be loaded into memory. Each chunk is therefore hashed with SHA-256 as it is read (sender) and as it is stored (receiver). The file's root is SHA-256(label ‖ file size ‖ all chunk hashes in order), the same piece-hash approach BitTorrent uses. The sender sends its root after the last chunk. The receiver compares it with its own root in constant time. Only a match produces a downloadable file; a mismatch deletes the data and both sides show **Failed**.

## Chunking, reassembly and resource limits

All limits are in [`src/config.ts`](../src/config.ts).

- Binary frames have an 8-byte header (transfer handle, chunk index). Chunk size is 64 KiB, or less if the peer's SCTP `max-message-size` is smaller.
- The receiver accepts a frame only if the handle matches the active transfer, the index is exactly the next one, and the length is exactly what the announced size implies.
- **Flow control:** the receiver acknowledges every 16 chunks *after* they are written to storage. The sender keeps at most 64 chunks (4 MiB) unacknowledged and pauses while the DataChannel buffer is above 4 MiB. A sender that ignores the window is disconnected.
- **Storage:** received chunks stream into the browser's Origin Private File System (OPFS), up to 16 GiB per file, after checking `navigator.storage.estimate()`. Browsers without OPFS writable streams fall back to Blob parts in memory, limited to 512 MiB per file.
- One incoming file at a time, at most 1,000 received files per connection, 200 queued files to send.
- A transfer fails if no progress is seen for 60 seconds.

## Credentials and cleanup

- Invite and response codes, nonces and the safety code exist only in memory. They are removed from the UI and from state once the channel opens or the attempt ends. They are never written to storage or logs.
- TURN usernames and passwords are never saved. Only "use public STUN" and a custom server URL are stored, in `localStorage`.
- Error messages shown to users never contain SDP, codes, nonces or stack traces. Technical causes go to the developer console only as `cause` objects.
- On disconnect: `bye` is sent, the DataChannel and `RTCPeerConnection` are closed, and active transfers are failed and their partial files deleted.
- Each tab keeps its OPFS folder under a Web Lock. Closing the tab deletes the folder; if the tab crashed, the next visit deletes folders whose lock is no longer held. Download blob URLs are revoked after 60 seconds.
- The repository and the GitHub Actions workflow contain no secrets.

## Reporting a problem

Please open a private security advisory on the GitHub repository rather than a public issue.
