# Testing

Only tests that were actually run are reported as passing.

## Automated checks (run on every push by GitHub Actions)

| Check | Command | Status |
|---|---|---|
| TypeScript strict type check | `npm run typecheck` | passing |
| ESLint (typescript-eslint strict, type-aware) | `npm run lint` | passing |
| Unit tests: 70 tests | `npm test` | passing |
| Production build + CSP present | `npm run build` | passing |

The unit tests cover:

- **Signaling**: round trip; whitespace tolerance; wrong prefix; garbage; oversized input; a decompression bomb; extra or missing fields; bad session id; wrong code type; response for a different invite; expired and future-dated codes; SDP with audio/video sections, a missing fingerprint, the wrong setup role, or control characters.
- **Peer authentication**: matching codes for honest peers; a man-in-the-middle simulation (different codes); a commitment mismatch is detected; out-of-order messages are rejected; unlocking requires both confirmations; a remote mismatch report closes the connection; the code depends on every input.
- **Protocol**: exact-schema validation, including a prototype-pollution key; the rate limiter; binary frames.
- **Transfer engine** (two engines over an in-memory DataChannel-like link): a multi-chunk file arrives intact; several files including an empty one; both directions at once; a small peer message limit; bytes altered in transit → failed and discarded; wrong announced hash → failed; cancel by the sender and by the receiver; removing a queued file; size-limit and no-space rejection; connection drop; file-name sanitising.
- **Malicious sender**: unannounced data; out-of-order chunks; wrong chunk length; end marker before all chunks; ignoring flow control; a second concurrent file; replies for unknown transfers.

## Two-browser end-to-end tests

`npm run test:e2e` builds the app, serves the production build, and drives **two separate browser processes** (Chromium ⇄ Chromium and Chromium ⇄ Firefox) through the real UI with no STUN/TURN server. Results are recorded below once run.
