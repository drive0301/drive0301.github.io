# P2P Drive

Send files straight from one browser to another. No accounts, no uploads, no cloud storage.

**Live app:** https://drive0301.github.io/

Files travel over an encrypted WebRTC DataChannel between the two browsers. The website is static (GitHub Pages) and never sees your files.

## How to use it

1. **Person A** clicks **Create invite** and sends the invite code to person B (chat, e-mail, anything).
2. **Person B** clicks **Join with invite**, pastes it, and sends back the **response code**.
3. Person A pastes the response and clicks **Connect**.
4. Both screens show an **8-digit safety code**. Compare it on a call or in person, not in the same chat, and both click **Codes match**.
5. Drop files and click **Send**. Either person can send. Received files are checked with SHA-256 before they can be saved.

By default the app talks to **no servers at all**, which works when both devices are on the same network. For different networks, turn on the public STUN server, or add your own STUN/TURN server, under **Network settings** on both devices.

## Features

- Drag and drop or pick multiple files; review and remove them before sending
- Chunked streaming: large files are read from disk piece by piece and written into the browser's private storage, never held whole in memory
- Live progress, speed and time remaining; cancel from either side
- SHA-256 integrity check on every file
- Peer authentication with a commit-then-reveal safety code bound to the DTLS fingerprints and an ECDH key exchange
- Two layers of encryption: DTLS, plus AES-256-GCM on every message (names, chunks, control) with per-connection keys, forward secrecy and padding
- Strict validation of codes and protocol messages, plus size, rate and storage limits
- Connection status that never claims a connection before it exists; shows direct vs relayed route and DTLS details
- Session history; nothing kept after the page closes
- Responsive dark UI; no analytics, no tracking, strict Content Security Policy

## Documentation

- [Signaling approach and its limits](docs/SIGNALING.md): why the codes are copied by hand, and what automatic discovery would need
- [Security design](docs/SECURITY.md): threat model, peer authentication, integrity, resource limits, cleanup
- [Privacy](docs/PRIVACY.md): what is exchanged, who can see your IP address, what is stored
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
npm run build        # production build in dist/
npm run preview      # serve the production build on http://localhost:4173/
npx playwright install chromium firefox
npm run test:e2e     # two real browser instances connect and transfer files
```

### Code layout

```
src/
  config.ts          every limit and constant in one place
  signaling/         invite/response code format and validation, SDP checks
  webrtc/            RTCPeerConnection + DataChannel, ICE settings, route/DTLS stats
  auth/              safety-code peer authentication
  protocol/          control-message schema, binary chunk frames
  transfer/          chunked send/receive engine, hash list, storage, file-name sanitising
  session/           controller that ties it together and feeds React
  components/        UI
  lib/               bytes/encoding, randomness, hashing, errors
  test/              unit tests
e2e/                 Playwright tests with two separate browser processes
```
