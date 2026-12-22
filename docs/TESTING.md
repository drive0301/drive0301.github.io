# Testing

Only tests that were actually run are reported as passing.

## Automated checks (run on every push by GitHub Actions)

| Check | Command | Status |
|---|---|---|
| TypeScript strict type check | `npm run typecheck` | passing |
| ESLint (typescript-eslint strict, type-aware) | `npm run lint` | passing |
| Unit tests: 136 tests | `npm test` | passing |
| Production build + CSP present, offline single-file version built with hash-based CSP | `npm run build` | passing |

The unit tests cover:

- **Signaling**: round trip; whitespace tolerance; wrong prefix; garbage; oversized input; a decompression bomb; extra or missing fields; bad session id; wrong code type; response for a different invite; expired and future-dated codes; SDP with audio/video sections, a missing fingerprint, the wrong setup role, or control characters.
- **Peer authentication**: matching codes for honest peers; a man-in-the-middle simulation with its own DTLS certificates, and one that relays DTLS but swaps only the ECDH keys (different codes in both cases); a commitment mismatch is detected; an ECDH key that is not on the curve is refused; an invalid ML-KEM-768 key is refused before anything is answered; security messages without the post-quantum part, or with the wrong size, are refused; a changed ML-KEM ciphertext leaves the two sides with different keys so nothing can be read; the session keys change when only the post-quantum secret changes; session keys exist only after both confirmations, match across the two sides, are non-extractable, and differ per direction; out-of-order messages are rejected; unlocking requires both confirmations; a remote mismatch report closes the connection; the code depends on every input.
- **Second encryption layer (AES-256-GCM)**: control messages and file frames round-trip in order; padding to 256-byte multiples hides name lengths; the same message never gives the same ciphertext; tampered, replayed, reordered, dropped, truncated, wrong-key and reflected messages are all refused; nothing works after the keys are destroyed.
- **Protocol**: exact-schema validation, including a prototype-pollution key; the rate limiter; binary frames.
- **Transfer engine** (two engines over an in-memory DataChannel-like link): a multi-chunk file arrives intact; back-to-back files with slow storage (regression test for a race found in browser testing); several files including an empty one; both directions at once; a small peer message limit; bytes altered in transit → failed and discarded; wrong announced hash → failed; cancel by the sender and by the receiver; removing a queued file; size-limit and no-space rejection; connection drop; file-name sanitising.
- **Short codes**: 8 characters from the 29-symbol alphabet with no ambiguous characters, no repeats in 300 codes, every symbol used evenly; typing variants accepted (lower case, spaces, dashes); clear messages for wrong length and forbidden characters.
- **Meeting messages**: same code gives the same meeting place, a different code a different one and can't decrypt; all messages the same size with no readable content; tampered, truncated, foreign and wrong-meeting-place messages refused; only the three exact message shapes accepted.
- **Relay events**: valid NIP-01 id and BIP-340 signature; a different one-time key for every event.
- **Meeting exchange** (host and guest over an in-memory meeting point): invite and response arrive and nothing readable passes through; a guest with a different code is ignored; only the first answer is accepted.
- **Encrypted storage of received files**: no plain data reaches storage; each chunk carries a GCM tag; a changed byte or swapped chunks make opening fail; each file gets its own key; empty files work.
- **Photo info removal**: JPEG EXIF/XMP/comments, PNG text and time chunks, WebP EXIF/XMP removed with orientation kept; damaged files left unchanged.
- **Size padding**: Padmé rounding values and ≤ 12% overhead; file offers with the wrong padding count refused.
- **Shared pad** (two pads over an in-memory link): typing syncs both ways and simultaneous edits end the same on both sides; typing leaves in batches, not per keystroke; a 200,000-character paste is split into ≤ 16 KiB pieces and put back together; a late joiner catches up through the state exchange; the language is shared and an unknown language is ignored; the friend's cursor stays on the right text when text is added before it; clear works for both and undo brings it back; undo never undoes the friend's typing; a pad without a connection works locally and sends nothing; nothing is sent or accepted after the connection ends; empty, unknown, broken, repeated, oversized and flooding pad messages and malformed cursors are refused.
- **Malicious sender**: unannounced data; out-of-order chunks; wrong chunk length; end marker before all chunks; ignoring flow control; a second concurrent file; replies for unknown transfers.

## Two-browser end-to-end tests

`npm run test:e2e` builds the app, serves the production build, and drives **two separate browser processes** (Chromium ⇄ Chromium and Chromium ⇄ Firefox) through the real UI. Each peer is its own browser process with its own profile. Files are created on disk, sent through the UI, downloaded on the other side, and their SHA-256 compared with the original.

STUN is switched off in the tests, so the browsers connect over this machine only. Short codes use a **local test relay** (`e2e/test-relay.mjs`), which checks every event's id and signature and records what it saw. A second, unreachable relay address checks that one dead meeting point doesn't break anything. Set `E2E_BASE_URL` to run the tests against another copy instead, for example one that uses the real public relays.

### Results: 2026-12-22 (evening), post-quantum keys, new layout and final audit (Windows 11, Playwright 1.66, same machine, STUN off)

- **Post-quantum key exchange** (P-256 + ML-KEM-768): unit tests 136 passed (4 new). Every end-to-end connection now also checks that both sides show **End-to-end encrypted · post-quantum** and that the connection details name ML-KEM-768. Cost measured in real browsers: about 0.05 s the first time (Chrome 64 ms, Firefox 55 ms, Chrome slowed 6× 57 ms), 3–4 ms after that, once per connection; the page grew by 8.9 KB (gzip). File transfer speed is not affected.
- **New layout**: screenshots checked at 1920 × 1080, 1366 × 768, 820 × 1180 and a Pixel 7: nothing wider than the screen; the pad ends 19 px above the bottom on a computer and fits the first screen on the phone. The phone test now also checks that the pad comes before the connection card on the pad tab and that the Files / Shared pad bar stays on screen while scrolling.
- **No console output**: two tests now record every console message of both browsers during a full session (files both ways; the shared pad) and fail if the app writes anything. The only messages seen came from the browsers themselves: the test's deliberately unreachable meeting point, and a Firefox notice about task scheduling.
- **A flaky test, root cause found**: "ICE failed" between Chromium and Firefox in about 1 of 10 connections. Reproduced with plain WebRTC and no app code: 18 of 20 connected while the browsers hid their local addresses behind random `.local` (mDNS) names, 20 of 20 with real addresses. So the `.local` lookup between the two browsers on this Windows machine sometimes fails. Real users also have STUN and the relay, so one failed lookup doesn't stop them; the tests switch both off, so Chromium ⇄ Firefox tests now use real local addresses (Chromium ⇄ Chromium keeps the `.local` names). After the change: all Chromium ⇄ Firefox tests three times in a row, **24 of 24 passed** (300 MiB at 2.1–3.0 MiB/s on this machine).
- **Two weak test checks fixed**: the short-code test searched the meeting point's ciphertext text for short words such as "sdp", which random base64 letters contain now and then (a false alarm, not a leak); it now decodes each message and checks the raw bytes for the markers a leaked offer or answer would really contain. The console check now also knows Firefox's "connection … was interrupted while the page was loading" note about the test's dead meeting point. Both tests then passed 3 times each (9 of 9).
- **Final complete run**: **22 passed, 0 failed**, 1 skipped (Private route, run on the live site). 300 MiB in 29.4 s Chromium ⇄ Chromium (10.2 MiB/s), 62.5 s Chromium ⇄ Firefox (4.8 MiB/s).
- **On the live site** after the push (real public meeting points and the real ExpressTURN relay, post-quantum build): short code Chromium ⇄ Firefox (both tests), Private route (8 MiB in 12.6 s), shared pad and shared pad on a phone: **5 of 5 passed**.
- **Audit**: no duplicate tests; dead code removed (one unused icon, unused CSS for an old dialog and an old empty-pad screen, six needless exports); `npm audit`: 0 vulnerabilities; no `innerHTML`, `eval` or similar in the app; the old Metered API key is in no file and nowhere in the git history.

### Results: 2026-12-22, shared pad (Windows 11, Playwright 1.66, same machine, STUN off)

- Full suite: **22 passed, 1 skipped** (Private route needs the real relay; it runs against the live site). Speeds unchanged: 300 MiB in 35.8 s Chromium ⇄ Chromium (8.4 MiB/s), 74.3 s Chromium ⇄ Firefox (4.0 MiB/s).
- New test **shared pad** (Chromium ⇄ Firefox, production build with the strict Content Security Policy): the editor's styles apply (inside its shadow root); spellcheck, Grammarly, translation and autocorrect are off; a "new changes" dot on the other side; text both ways; both typing at the same moment end with the same 33 characters on both screens; shared language and code colours; the "Friend" cursor; clear for both and undo; **Save** gives exactly the text; no pad text in localStorage, sessionStorage or private storage; read-only after disconnect; no Content Security Policy errors.
- Later the same day the pad was changed to work without a connection too (local only) and to start empty on every new connection. The pad test now also types before connecting (the draft is gone after connecting and never reaches the other side), keeps typing after a disconnect (stays local), and reconnects (both pads empty, new text syncs).
- New test **shared pad on a phone** (Chromium with Pixel 7 emulation: touch, mobile screen, Android user agent ⇄ desktop Chromium): local typing before connecting, an empty pad after connecting, typing both ways, nothing wider than the screen, the editor at least 300 × 300 px, and the language, save and clear controls fully on screen. Not tested on a real phone. In emulation, typing with no gap at all between keys can merge one Enter into the next line; at 30 ms or more per key (faster than people type) every line came out right.
- **On the live site** (https://git-io403.github.io/, real public meeting points and the real ExpressTURN relay): short code Chromium ⇄ Firefox (both tests), Private route (8 MiB in 13.3 s), shared pad and shared pad on a phone: **5 of 5 passed**.
- The **offline version** test now also types in the shared pad (its policy allows only the inlined code by hash).
- Pad and offline tests repeated twice more: 4 of 4 passed.
- Found and fixed while testing: CodeMirror's `<style>` tags were blocked by the policy (moved into a shadow root); the editor's HTML/Markdown support contains `<!--`, which the offline builder now escapes as `\x3C` and checks with `node --check`.

### Results: 2026-12-20 (night), built-in relay and Private route

Two free relays were measured from this network with two WebRTC connections in one browser, relay only, sending 6–12 MiB:

| Relay | Sent in bursts | Steady 400 KiB/s | Steady 1,200 KiB/s | Steady 2,400 KiB/s |
|---|---|---|---|---|
| Metered Open Relay | stalls (almost nothing for 30 s+) | 0.39 MiB/s | stalls | — |
| ExpressTURN | stalls | 0.39 MiB/s | 1.13 MiB/s | stalls |

ExpressTURN was chosen, and the app sends at a steady 1,000 KiB/s whenever the route goes through the relay. Metered also failed to connect in 1 of 2 app tests here, partly during a short DNS outage on this network.

`E2E_EXPECT_RELAY=1` runs the **Private route** test against a build with the real relay: both people turn on Private route; the invite and the response must contain **only** relay addresses (`typ relay`, no local, `.local` or STUN addresses); the route must show "Through the relay"; an 8 MiB file must arrive with an equal SHA-256.

- First runs found two bugs, both fixed: (1) unpaced sending stalled on the relay ("the transfer stalled"); (2) a pacing formula mistake capped relayed transfers at 512 KiB/s.
- After the fixes, against the production build served locally, the Private route test was repeated 3 times per browser pair: **6 of 6 passed**. Chromium ⇄ Firefox took 12.6–13.2 s for 8 MiB, including about 3 s to offer and accept the file (about 0.8 MiB/s). Chromium ⇄ Chromium took 12.7 and 13.1 s, and once 50.5 s: the relay slowed down mid-transfer and the transfer recovered and finished intact.
- In the same session, the full local suite passed (20 of 20; the relay test is skipped without the real relay), and the short-code, photo and Wipe-all tests passed 7 of 7 on the production build with the public meeting points.

### Results: 2026-12-20, short codes and privacy features (Windows 11, Playwright 1.66, same machine, STUN off)

**Full suite with the local test relay: 20 of 20 passed** (5.7 min). The first run of the new tests found a real weakness: after a download, the decrypted copy of a received file sat in the browser's storage for a minute. It was fixed by decrypting files up to 64 MiB in memory only, and the test now checks the storage both before and after downloading.

| New test | Chromium ⇄ Chromium | Chromium ⇄ Firefox |
|---|---|---|
| Connect with an 8-character code (typed in lower case with a space), equal safety numbers, files both ways (90 KB text, 3 MB, 98 KB) with SHA-256 equal. Plain text not in browser storage before or after download. The relay saw only valid, same-size, unreadable events, each signed by a different key, with no code, SDP or address inside. No CSP violations. | pass | pass |
| "Hide when files are sent": both sides show the constant stream; a 700 KB file arrives intact during it; turning it off ends it on both sides | pass | pass |

| New test (Chromium) | Result |
|---|---|
| Wrong-length and forbidden-character codes get clear messages; a wrong but valid code finds nobody while the real code keeps waiting; cancel works; the right code still connects afterwards | pass |
| A JPEG with fake GPS, camera and comment data arrives without them, still a valid 64×48 picture, and the sender sees "Hidden photo info removed"; with the option off it arrives byte-for-byte the same | pass |
| "Wipe all" disconnects (the other side is told), empties the received list, leaves no files in browser storage and no saved settings | pass |
| The offline single file, opened from disk, connects with a short code and transfers both ways, makes no requests to any website, and has no CSP violations | pass |

The long-code tests from 2026-12-19 (below) were updated for the new start screen and all passed in the same run (300 MiB: 9.5 MiB/s Chromium ⇄ Chromium, 5.2 MiB/s Chromium ⇄ Firefox).

**Through the real public relays:** the production build (all 10 public relays) was served locally and the short-code, photo and Wipe-all tests were run against it: **7 of 7 passed**. The two short-code connection tests were then repeated 4 times each: **8 of 8 passed**. During these runs `relay.damus.io` answered "503 unavailable"; the other relays covered for it.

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

- **Two physical devices on different networks or countries.** The automated runs use one machine. Cross-network connections depend on NATs and firewalls; they need STUN (on by default) and, on very strict networks, TURN. Try them by hand with the live site.
- **Safari / iOS.** Playwright's WebKit build is not Safari's WebRTC stack. Safari is expected to work (it supports every API used; it falls back to in-memory storage if OPFS writable streams are missing), but this has not been verified on a real device.
- **Files above ~300 MiB, and multi-gigabyte files.** These are designed for (streamed to disk) but were not part of the automated run.
