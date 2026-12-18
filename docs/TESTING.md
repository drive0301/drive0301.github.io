# Testing

Only tests that were actually run are reported as passing.

## Automated checks (run on every push by GitHub Actions)

| Check | Command | Status |
|---|---|---|
| TypeScript strict type check | `npm run typecheck` | passing |
| ESLint (typescript-eslint strict, type-aware) | `npm run lint` | passing |
| Unit tests: 71 tests | `npm test` | passing |
| Production build + CSP present | `npm run build` | passing |

The unit tests cover:

- **Signaling**: round trip; whitespace tolerance; wrong prefix; garbage; oversized input; a decompression bomb; extra or missing fields; bad session id; wrong code type; response for a different invite; expired and future-dated codes; SDP with audio/video sections, a missing fingerprint, the wrong setup role, or control characters.
- **Peer authentication**: matching codes for honest peers; a man-in-the-middle simulation (different codes); a commitment mismatch is detected; out-of-order messages are rejected; unlocking requires both confirmations; a remote mismatch report closes the connection; the code depends on every input.
- **Protocol**: exact-schema validation, including a prototype-pollution key; the rate limiter; binary frames.
- **Transfer engine** (two engines over an in-memory DataChannel-like link): a multi-chunk file arrives intact; back-to-back files with slow storage (regression test for a race found in browser testing); several files including an empty one; both directions at once; a small peer message limit; bytes altered in transit → failed and discarded; wrong announced hash → failed; cancel by the sender and by the receiver; removing a queued file; size-limit and no-space rejection; connection drop; file-name sanitising.
- **Malicious sender**: unannounced data; out-of-order chunks; wrong chunk length; end marker before all chunks; ignoring flow control; a second concurrent file; replies for unknown transfers.

## Two-browser end-to-end tests

`npm run test:e2e` builds the app, serves the production build, and drives **two separate browser processes** (Chromium ⇄ Chromium and Chromium ⇄ Firefox) through the real UI with no STUN/TURN server. Each peer is its own browser process with its own profile; files are created on disk, sent through the UI, downloaded on the other side, and their SHA-256 compared with the original.

### Results: run 2026-12-19 on Windows 11, Playwright 1.66 (Chromium and Firefox builds), same machine, no STUN/TURN

| Test | Chromium ⇄ Chromium | Chromium ⇄ Firefox |
|---|---|---|
| Connect via codes, safety codes equal, sending locked until both confirm, 3 files A→B (3 MB, 1 KB, 0 B) + 1 file B→A, all SHA-256 equal, route shown as direct, no CSP violations | pass | pass |
| 300 MiB file streamed with progress/speed shown, SHA-256 equal | pass (8.4–11.2 MiB/s) | pass (4.0–4.1 MiB/s) |
| Cancel by sender, cancel by receiver; both sides show *cancelled*; nothing saved; connection still usable afterwards | pass | pass |
| Disconnect: the other side is told and shows *Not connected*; a new invite connects again and transfers | pass | pass |
| "They don't match" closes both sides with an explanation | pass | pass |

| Test (Chromium) | Result |
|---|---|
| Garbage invite, own invite pasted as response, a one-character-tampered code, and a response belonging to a different invite are all refused with clear messages | pass |
| Response pasted 70 s after it was created still connects | pass |

**12 of 12 passed.** The first runs found two real bugs, both fixed before this result:
1. The receiver reported success before the file was closed on disk, so a quickly following file was declined as "busy".
2. A rejected invite code sent the person back to the start screen, so the error message never appeared.

### Not covered automatically

- **Two physical devices on different networks.** The automated runs use one machine. Cross-network connections depend on NATs and firewalls; they need STUN (opt-in) and sometimes TURN. Try them manually with the live site.
- **Safari / iOS.** Playwright's WebKit build is not Safari's WebRTC stack. Safari is expected to work (it supports every API used; it falls back to in-memory storage if OPFS writable streams are missing), but this has not been verified on a real device.
- **Files above ~300 MiB, and multi-gigabyte files.** These are designed for (streamed to disk) but were not part of the automated run.
