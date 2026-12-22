# Security design

## Threat model

| Threat | Defence |
|---|---|
| Eavesdropping on the network | Two layers of encryption. WebRTC DTLS encrypts all DataChannel traffic with a fresh ECDSA P-256 certificate per connection. Inside it, every message after the safety check is sealed again with AES-256-GCM using keys from a separate hybrid ECDH + ML-KEM exchange (below). |
| "Record now, decrypt later" with a future quantum computer | The inner layer's keys come from P-256 **and** ML-KEM-768 (NIST FIPS 203, post-quantum) together. Breaking P-256 alone, which a large quantum computer could do, is not enough to read recorded traffic. (DTLS itself is not post-quantum; the inner layer is what protects the content.) |
| A weakness in the browser's DTLS | The inner AES-256-GCM layer keeps file names and contents unreadable even if DTLS were broken. |
| Traffic analysis of file names and message sizes | Every sealed message is padded to a multiple of 256 bytes; control messages to 1 KiB; every file chunk to the same size; each file's chunk count is padded up with Padmé (≤ 12% extra) using empty filler chunks. |
| Traffic analysis of timing and volume | Optional constant stream ("Hide when files are sent"): fixed-size sealed messages in fixed time slots in both directions; real data replaces filler. |
| Meeting points (relays) reading or changing the introduction | Meeting messages are AES-256-GCM encrypted with a key derived from the short code (PBKDF2-SHA-256, 300,000 rounds, then HKDF), bound to the meeting-place id, padded to one size, signed with a one-time key. A relay can drop or delay messages (denial of service) but can't read or forge them. Whatever arrives is validated like a pasted code, and the safety number still decides. |
| The relay (TURN) reading or changing traffic | TURN only forwards DTLS packets; DTLS and the inner AES-256-GCM layer protect them end to end, and the safety number rules out a relay in the middle. The relay's answer is strictly validated before use. Private route never falls back to a direct connection if the relay is unreachable. |
| Someone guessing a short code | 29⁸ ≈ 5·10¹¹ codes, valid for 10 minutes and accepted once. A correct guess only lets them try to connect; their safety number would not match. |
| Received files read from disk (crash leftovers, other software) | Each received file is stored encrypted with its own non-extractable AES-256-GCM key that lives only in the tab's memory; chunk index as nonce, so chunks can't be swapped. Decrypted only on download: up to 64 MiB in memory only; larger files into a temporary OPFS copy deleted after 60 s. |
| Recording traffic now and stealing keys later | Forward secrecy: both layers use ephemeral keys made for one connection and deleted when it ends. Nothing long-term exists to steal. |
| Someone tampers with the codes while they are copied (man in the middle) | **Safety-code check** (below). Transfers stay locked until both people confirm. |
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
answerer → offerer   auth-commit  c = SHA-256(label ‖ nonceB ‖ keyB)
offerer  → answerer  auth-nonce   nonceA, keyA, pqKeyA  (32 random bytes, ECDH P-256 public key, ML-KEM-768 public key)
answerer → offerer   auth-reveal  nonceB, keyB, pqCt    (offerer checks the commitment; pqCt = ML-KEM ciphertext to pqKeyA)

transcript  = SHA-256(label ‖ session id ‖ offerer DTLS fingerprints ‖ answerer DTLS fingerprints
                      ‖ nonceA ‖ nonceB ‖ keyA ‖ keyB ‖ pqKeyA)
safety code = first 48 bits of SHA-256(label ‖ transcript)  mod 10^8   → "1234 5678"
```

(All fields are length-prefixed. keyA, keyB and pqKeyA are fresh keys made for this connection only. The ML-KEM ciphertext pqCt is deliberately **not** in the safety code: the answerer chooses it after seeing everything else, so putting it in the code would let a cheater retry it until the codes collide. It is bound into the session keys instead, see below.)

- **Bound to the real connection:** the browser aborts DTLS if the peer's certificate does not match the fingerprint in the SDP. So the fingerprints in the code are the ones actually protecting the channel.
- **A man in the middle gets two different codes:** each half of the split connection has different fingerprints, nonces and ECDH keys. This holds even for an attacker who could somehow relay DTLS untouched and only swap the ECDH keys: the keys are in the transcript, so the codes differ.
- **The attacker can't grind a match:** the answerer commits to its nonce before it sees the offerer's. In every half-connection, one of the two nonces that set the code is random and fixed in advance from the attacker's point of view. One attempt succeeds with probability 10⁻⁸, and each failed attempt is visible to the users.
- This is the commit-then-reveal idea used by ZRTP and Bluetooth numeric comparison. Only standard SHA-256 is used. No new cryptographic primitives.

**The people must compare the code over a different channel** from the one used for the codes: a phone or video call, or in person. The UI says so. Pressing **Codes match** sends `auth-confirm`. File messages and binary frames that arrive before *both* confirmations are a protocol violation and close the connection. **They don't match** sends `auth-reject` and closes both sides.

## Second encryption layer (inside DTLS)

`src/auth/safetyCode.ts`, `src/auth/postQuantum.ts`, `src/auth/secureChannel.ts`. Standard primitives only: ECDH P-256, HKDF-SHA-256 and AES-256-GCM from Web Crypto, and ML-KEM-768 (NIST FIPS 203). No home-made cryptography.

- **Keys (hybrid, post-quantum):** each side makes a new ECDH P-256 key pair for every connection (private key non-extractable), and the offerer also makes a new ML-KEM-768 key pair. The answerer encapsulates a random secret to the offerer's ML-KEM key; the offerer decapsulates it. Both secrets go into HKDF-SHA-256 together, `IKM = ECDH secret ‖ ML-KEM secret`, with `salt = SHA-256(label ‖ transcript ‖ ML-KEM ciphertext)`, giving two AES-256-GCM keys: one for offerer→answerer, one for answerer→offerer. An attacker needs **both** secrets, so the keys stay safe while either P-256 or ML-KEM is unbroken. The keys are non-extractable and only released once **both** people have confirmed the safety code. Matching codes prove both sides used the same P-256 and ML-KEM public keys; a changed ML-KEM ciphertext only gives the two sides different keys, so the first sealed message fails and the connection closes.
- **ML-KEM library:** browsers' Web Crypto has no ML-KEM yet, so it comes from [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) 0.8.0 (pinned exact version, tested against NIST ACVP vectors). It has **not** been independently audited (only by its author). That is acceptable here only because it is used in hybrid mode: even a broken ML-KEM implementation leaves the keys exactly as strong as P-256 alone, which is what the app had before. The ML-KEM public key is validated as FIPS 203 requires, and its secret key and the shared secrets are overwritten with zeros once the session keys exist.
- **Cost:** under 0.1 s once per connection (measured: about 0.05 s the first time in Chrome and Firefox, 3–4 ms after that), and 2.2 KB more in the handshake. File transfer speed is not affected: files are still encrypted with AES-256-GCM in hardware.
- **What is sealed:** after the safety check, everything in both directions: file offers (names, sizes, hashes), acknowledgements, cancels and every file chunk. Only the safety-check messages themselves and the final `bye` stay DTLS-only, and they carry no file information.
- **Message format:** `AES-256-GCM(kind ‖ length ‖ data ‖ zero padding)` with a 128-bit tag. Padding rounds every message up to a multiple of 256 bytes, so exact file-name lengths are not visible from message sizes. (Total transfer volume still shows roughly how big a file is.)
- **Nonces:** 96 bits = 32 zero bits ‖ 64-bit message counter, per direction. The DataChannel is ordered and reliable, so both sides count in step; a nonce is never reused under one key. A dropped, replayed, reordered, reflected or altered message fails the GCM check and closes the connection at once.
- **Ordering:** encryption runs in parallel, but sealed messages are handed to the DataChannel strictly in counter order, and incoming messages are decrypted and handled one at a time in arrival order.
- **Before the check:** binary data or file messages arriving before both confirmations close the connection; so does any unencrypted file message after it.
- **Forward secrecy:** the ECDH and ML-KEM private keys and nonces are dropped as soon as the keys are derived, and the session keys are destroyed on disconnect. A later compromise of either device does not reveal past transfers.
- **Cost:** about 0.4% extra bytes on 64 KiB chunks. Speed is limited by the network, not by AES-GCM, which browsers run in hardware.

## Shared pad

`src/pad/padSession.ts`. Both sides hold a [Yjs](https://yjs.dev) document (a CRDT), so edits made at the same moment merge the same way on both screens without a server. Pad messages are a fourth sealed message kind (`pad`), so they get the same AES-256-GCM layer, counters and padding as everything else, and are accepted only after both people confirmed the safety number.

- **Messages:** a state vector at the start (answered with what the other side is missing), Yjs updates split into pieces of at most 16 KiB, and the cursor as two Yjs relative positions. Nothing else, and no names or colours.
- **Limits on the other side's data:** 200 pad messages per second, 8 MiB per update, 256 MiB per connection, and the text may not grow past 2,000,000 characters. A state vector may come only once. Malformed updates, state vectors or cursors, unknown message types and anything over a limit close the connection.
- **What the other side controls:** only the shared text and the language setting, which is checked against a fixed list. Their cursor is drawn by our own code with a fixed "Friend" label; nothing they send is ever turned into HTML.
- **Undo** only undoes this side's own edits.
- **Content Security Policy:** the editor (CodeMirror) normally adds its styles with `<style>` tags, which the policy blocks. It runs inside a shadow root instead, where its styles (and ours) are added as stylesheets built in code, which the policy allows. The policy itself was not loosened. The website loads the editor only when the pad is first opened; the offline version contains it.

## File integrity

`src/transfer/hashList.ts`. Web Crypto cannot hash a stream incrementally, and multi-gigabyte files must not be loaded into memory. Each chunk is therefore hashed with SHA-256 as it is read (sender) and as it is stored (receiver). The file's root is SHA-256(label ‖ file size ‖ all chunk hashes in order), the same piece-hash approach BitTorrent uses. The sender sends its root after the last chunk. The receiver compares it with its own root in constant time. Only a match produces a downloadable file; a mismatch deletes the data and both sides show **Failed**.

## Chunking, reassembly and resource limits

All limits are in [`src/config.ts`](../src/config.ts).

- Binary frames have an 8-byte header (transfer handle, chunk index). Chunk size is 64 KiB, or less if the peer's SCTP `max-message-size` is smaller.
- The receiver accepts a frame only if the handle matches the active transfer, the index is exactly the next one, and the length is exactly what the announced size implies.
- **Flow control:** the receiver acknowledges every 16 chunks *after* they are written to storage. The sender keeps at most 64 chunks (4 MiB) unacknowledged and pauses while the DataChannel buffer is above 4 MiB. A sender that ignores the window is disconnected.
- **Storage:** received chunks are encrypted (see the threat table) and stream into the browser's Origin Private File System (OPFS), up to 16 GiB per file, after checking `navigator.storage.estimate()`. Browsers without OPFS writable streams fall back to Blob parts in memory, limited to 512 MiB per file. Downloading a file needs room for one decrypted copy for about a minute.
- One incoming file at a time, at most 1,000 received files per connection, 200 queued files to send.
- A transfer fails if no progress is seen for 60 seconds.

## Credentials and cleanup

- Invite and response codes, nonces, ECDH keys, session keys and the safety code exist only in memory. They are removed from the UI and from state once the channel opens or the attempt ends. They are never written to storage or logs.
- TURN usernames and passwords are never saved. Only "use public STUN" and a custom server URL are stored, in `localStorage`, and only when they differ from the defaults.
- A copied code is cleared from the clipboard after 60 seconds and when the connection opens (best effort: browsers allow clipboard writes only while the page has focus).
- **Wipe all** ends the connection with `bye`, destroys the keys, deletes every received, queued and decrypted file, removes this tab's OPFS folder and the saved settings, clears a copied code and reloads a blank page.
- Error messages shown to users never contain SDP, codes, nonces or stack traces. Technical causes are kept as `cause` objects and printed to the developer console only in development builds; the live site prints nothing.
- On disconnect: `bye` is sent, the session keys are destroyed, the DataChannel and `RTCPeerConnection` are closed, and active transfers are failed and their partial files deleted.
- Each tab keeps its OPFS folder under a Web Lock. Closing the tab deletes the folder; if the tab crashed, the next visit deletes folders whose lock is no longer held. Download blob URLs are revoked after 60 seconds.
- The repository and the GitHub Actions workflow contain no secrets.

## Reporting a problem

Please open a private security advisory on the GitHub repository rather than a public issue.
