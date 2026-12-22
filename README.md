# Git IO

Send files and write together, straight from one browser to another. No accounts, no uploads, no cloud storage.

**Live app:** https://git-io403.github.io/

**User guide:** [docs/USER_GUIDE.md](docs/USER_GUIDE.md): how to use it, how it keeps you safe, and how it compares with other tools.

Files travel over an encrypted WebRTC DataChannel between the two browsers. The website is static (GitHub Pages) and never sees your files.

## How to use it

1. **Person A** presses **Create code** and gets an 8-character code like `K7M2-9QXA`.
2. A tells B the code, for example on a phone call.
3. **Person B** presses **Enter code**, types it, and presses **Connect**.
4. Both screens show an **8-digit safety number**. Read it to each other on the call. If it matches, both press **Codes match**.
5. Drop files and press **Send**. Either person can send. Every file is checked with SHA-256 before it can be saved.
6. Or open **Shared pad** and type together, live. Both people see each other's text and cursor as they type. Without a connection the pad works on your device only; every new connection starts a new, empty pad.

The two devices find each other through public meeting points (Nostr relays). They only ever see encrypted messages, never files. Files go directly between the devices. **Use long codes instead** skips the meeting points entirely: the two people copy two long codes between them.

STUN is on by default, so devices on different networks and in different countries can connect. When a strict network (some offices, schools and mobile carriers) blocks direct connections, the encrypted data goes through a relay (ExpressTURN, about 1 MB/s) instead. **Private route** sends everything through the relay, so the other person never sees your IP address.

## Features

- **Shared pad**: a live code editor for the two of you (line numbers, colours for 15 languages, search, undo, the friend's cursor). The text goes only between your two devices, inside both encryption layers, and is never saved anywhere. Spellcheck, autocorrect, translation and Grammarly are switched off in it, so the browser can't send your text anywhere
- **Private route**: everything through a relay, like a VPN for this app; your IP address stays hidden from the other person
- **8-character codes** you can say on a phone call; meeting messages encrypted with a key made from the code
- Peer authentication with a commit-then-reveal safety number bound to the DTLS fingerprints and a hybrid key exchange
- Two layers of encryption: DTLS, plus AES-256-GCM on every message (names, chunks, control) with per-connection keys and forward secrecy
- Post-quantum: the inner layer's keys come from P-256 **and** ML-KEM-768 (NIST FIPS 203) together, so traffic recorded today stays safe from future quantum computers
- Size hiding: padded messages, same-size chunks, padded chunk counts; optional constant stream that hides **when** files are sent
- **Remove hidden photo info**: GPS location, camera and dates are stripped from JPEG, PNG and WebP before sending
- Received files stay inside the app, **encrypted at rest** with a per-file key kept only in memory
- **Wipe all** button: disconnect and delete everything at once; copied codes cleared from the clipboard
- **Offline version**: the whole app as one HTML file that loads nothing from any website
- Chunked streaming of large files (up to 16 GiB) with live progress, speed and time remaining; cancel from either side
- Strict validation of codes and protocol messages, plus size, rate and storage limits
- No accounts, no analytics, no tracking, strict Content Security Policy

## Documentation

- [Signaling](docs/SIGNALING.md): how short codes and meeting points work, long codes, STUN and TURN
- [Security design](docs/SECURITY.md): threat model, peer authentication, integrity, resource limits, cleanup
- [Privacy](docs/PRIVACY.md): who can see what, the meeting points, size hiding, photos, what is stored
- [Deployment](docs/DEPLOYMENT.md): GitHub Pages setup and troubleshooting
- [Testing](docs/TESTING.md): what was tested and how

## Development

Requires Node.js 20.19 or newer.

```bash
npm install
npm run dev          # development server
npm run typecheck    # TypeScript (strict)
npm run lint         # ESLint
npm test             # unit tests (Vitest)
npm run build        # production build in dist/, plus dist/git-io-offline.html
npm run preview      # serve the production build on http://localhost:4173/
npx playwright install chromium firefox
npm run test:e2e     # two real browser instances connect and transfer files (uses a local test relay)
```

### Code layout

```
src/
  config.ts          every limit and constant in one place
  signaling/         invite/response code format and validation, SDP checks
  rendezvous/        short codes, meeting-message encryption, Nostr relay client
  webrtc/            RTCPeerConnection + DataChannel, ICE settings, route/DTLS stats
  auth/              safety-code peer authentication, hybrid P-256 + ML-KEM-768 keys, second encryption layer
  pad/               shared pad: Yjs document sync over the encrypted channel, languages
  protocol/          control-message schema, binary chunk frames
  transfer/          chunked send/receive engine, hash list, storage, file-name sanitising
  session/           controller that ties it together and feeds React
  components/        UI
  privacy/           photo metadata removal, Padmé padding
  lib/               bytes/encoding, randomness, hashing, errors, clipboard
  test/              unit tests
e2e/                 Playwright tests with two separate browser processes, and a local test relay
scripts/             make-offline.mjs builds the single-file offline version
```
