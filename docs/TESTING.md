# Testing

Only tests that were actually run are reported as passing.

## Automated checks (run on every push by GitHub Actions)

| Check | Command | Status |
|---|---|---|
| TypeScript strict type check | `npm run typecheck` | passing |
| ESLint (typescript-eslint strict, type-aware) | `npm run lint` | passing |
| Unit tests: 82 tests | `npm test` | passing |
| Production build + CSP present | `npm run build` | passing |

The unit tests cover:

- **Signaling**: round trip; whitespace tolerance; wrong prefix; garbage; oversized input; a decompression bomb; extra or missing fields; bad session id; wrong code type; response for a different invite; expired and future-dated codes; SDP with audio/video sections, a missing fingerprint, the wrong setup role, or control characters.
- **Peer authentication**: matching codes for honest peers; a man-in-the-middle simulation with its own DTLS certificates, and one that relays DTLS but swaps only the ECDH keys (different codes in both cases); a commitment mismatch is detected; an ECDH key that is not on the curve is refused; session keys exist only after both confirmations, match across the two sides, are non-extractable, and differ per direction; out-of-order messages are rejected; unlocking requires both confirmations; a remote mismatch report closes the connection; the code depends on every input.
- **Second encryption layer (AES-256-GCM)**: control messages and file frames round-trip in order; padding to 256-byte multiples hides name lengths; the same message never gives the same ciphertext; tampered, replayed, reordered, dropped, truncated, wrong-key and reflected messages are all refused; nothing works after the keys are destroyed.
- **Protocol**: exact-schema validation, including a prototype-pollution key; the rate limiter; binary frames.
- **Transfer engine** (two engines over an in-memory DataChannel-like link): a multi-chunk file arrives intact; back-to-back files with slow storage (regression test for a race found in browser testing); several files including an empty one; both directions at once; a small peer message limit; bytes altered in transit → failed and discarded; wrong announced hash → failed; cancel by the sender and by the receiver; removing a queued file; size-limit and no-space rejection; connection drop; file-name sanitising.
- **Malicious sender**: unannounced data; out-of-order chunks; wrong chunk length; end marker before all chunks; ignoring flow control; a second concurrent file; replies for unknown transfers.

## Two-browser end-to-end tests

`npm run test:e2e` builds the app, serves the production build, and drives **two separate browser processes** (Chromium ⇄ Chromium and Chromium ⇄ Firefox) through the real UI with no STUN/TURN server. Each peer is its own browser process with its own profile; files are created on disk, sent through the UI, downloaded on the other side, and their SHA-256 compared with the original.

### Results: 2026-12-19, after adding the second encryption layer (Windows 11, Playwright 1.66, Chromium and Firefox builds, same machine, no STUN/TURN)

| Test | Chromium ⇄ Chromium | Chromium ⇄ Firefox |
|---|---|---|
| Connect via codes, safety codes equal, sending locked until both confirm, 3 files A→B (3 MB, 1 KB, 0 B) + 1 file B→A, all SHA-256 equal, route shown as direct, no CSP violations | pass | pass |
| 300 MiB file streamed with progress/speed shown, SHA-256 equal (every chunk sealed with AES-256-GCM) | pass (7.0–8.0 MiB/s) | pass (2.7–4.0 MiB/s) |
| Cancel by sender, cancel by receiver; both sides show *cancelled*; nothing saved; connection still usable afterwards | pass | pass |
| Disconnect: the other side is told and shows *Not connected*; a new invite connects again and transfers | pass | pass |
| "They don't match" closes both sides with an explanation | pass | pass |

| Test (Chromium) | Result |
|---|---|
| Garbage invite, own invite pasted as response, a one-character-tampered code, and a response belonging to a different invite are all refused with clear messages | pass |
| Response pasted 70 s after it was created still connects | pass |

**Full suite: 12 of 12 passed.** The connection-heavy tests (disconnect-and-reconnect on both browser pairs, late paste) were also repeated 8 times each: **23 of 24 passed**.

The one failure: Firefox reported *ICE failed*, so the two browsers never found a network path. This happens before the channel opens, so before any encryption or safety-code code runs. It is Firefox occasionally failing to resolve Chromium's hidden `*.local` address on this machine with no STUN server, and it appeared in about 1 of 20 Chromium ⇄ Firefox connections in these runs. The app shows the correct message ("The devices could not reach each other…"); starting again connects.

Bugs found by these runs and fixed before the result above:
1. **Different safety codes on two honest devices (failed safe).** On a fast connection Chrome can open the channel before it has filled in `pc.remoteDescription`, so the inviter read an empty list of the other side's certificate fingerprints. The codes then differed, so people would have refused the connection; no security loss, but a broken connection. Fingerprints are now taken from the exact, validated codes, and the security check refuses to start if any are missing.
2. **Inviter stuck on "Connecting…"** in the same race: the "response accepted" step moved the screen back after the channel had already opened. It now only moves forward.

Earlier runs found two other bugs, also fixed: the receiver reported success before the file was closed on disk, so a quickly following file was declined as "busy"; and a rejected invite code sent the person back to the start screen, so the error never appeared.

### Not covered automatically

- **Two physical devices on different networks.** The automated runs use one machine. Cross-network connections depend on NATs and firewalls; they need STUN (opt-in) and sometimes TURN. Try them manually with the live site.
- **Safari / iOS.** Playwright's WebKit build is not Safari's WebRTC stack. Safari is expected to work (it supports every API used; it falls back to in-memory storage if OPFS writable streams are missing), but this has not been verified on a real device.
- **Files above ~300 MiB, and multi-gigabyte files.** These are designed for (streamed to disk) but were not part of the automated run.
