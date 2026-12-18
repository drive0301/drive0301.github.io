Act as a senior software architect, frontend engineer, and WebRTC security specialist. Build a complete, production-quality, anonymous peer-to-peer (P2P) file-sharing web application.

The application should provide a modern file-sharing experience similar to a cloud drive, but files must transfer directly between users rather than being uploaded to centralized cloud storage.

Do not build a visual-only prototype. Implement the actual application, connection logic, security controls, file transfer functionality, and deployment configuration.

## 1. Technology Stack

Use:

- React
- TypeScript
- Vite
- WebRTC DataChannels
- Web Crypto API
- HTML5 File API and Streams API where appropriate
- CSS or a suitable styling solution
- GitHub Actions for deployment
- GitHub Pages for frontend hosting

Keep the architecture modular, maintainable, and well documented.

## 2. Strict Infrastructure Restrictions

The following restrictions are mandatory:

- Host the frontend on GitHub Pages.
- Use GitHub as the source-code repository only.
- Do not upload users' files to GitHub.
- Do not use Vercel.
- Do not use Supabase.
- Do not use Firebase.
- Do not use AWS.
- Do not use Cloudflare R2.
- Do not introduce centralized cloud file storage.
- Do not introduce an external file-hosting provider.
- Do not require users to create accounts.
- Do not create a public file directory.
- Do not add QR codes.
- Do not introduce unnecessary analytics or tracking.

Do not silently introduce additional hosting services or third-party infrastructure.

## 3. Core Application Functionality

Implement the following features:

### File Management

- Select files from the local device.
- Drag and drop files into the application.
- Support multiple files.
- Display file names, sizes, and types.
- Show selected files before sending.
- Allow users to remove files from the transfer queue.
- Display received files.
- Allow users to download received files.
- Support large files through chunked transfer rather than loading entire files into memory.

### File Transfer

- Send files directly between connected peers.
- Receive files directly from connected peers.
- Display real-time transfer progress.
- Show transfer speed and transferred size.
- Show estimated remaining time where reliable.
- Support multiple-file transfers.
- Allow transfers to be cancelled.
- Handle interrupted connections.
- Clearly display successful and failed transfers.

### Connection Interface

- Provide a clear Send and Receive experience.
- Show connection status.
- Show whether a peer is connected, connecting, or disconnected.
- Display transfer and security status.
- Never imply that a peer is connected before the connection has actually been established.

## 4. Peer-to-Peer Architecture

Use WebRTC DataChannels for file transmission.

The actual file data must travel directly between peers whenever a direct connection is possible.

Understand and implement the distinction between:

- Signaling: exchanging connection information to establish a peer connection.
- Peer connection: establishing a connection between the two browsers.
- Data transfer: transferring file data through WebRTC DataChannels.

GitHub Pages is a static hosting platform and cannot run a signaling backend.

Therefore:

- Do not falsely claim that GitHub Pages alone provides automatic peer discovery.
- Do not introduce a signaling server without explicit approval.
- If no signaling infrastructure is permitted, implement a secure, documented manual text-based signaling mechanism.
- Do not use QR codes.
- Explain the limitations of manual signaling and what additional infrastructure would be needed for automatic peer discovery.
- Keep signaling data separate from actual file contents.

## 5. Security Requirements

Security is a core requirement, not an optional feature.

Implement:

1. WebRTC's DTLS-encrypted transport.
2. Secure peer connection negotiation.
3. Cryptographically secure random values using the Web Crypto API.
4. Peer authentication that prevents unauthorized connections and connection substitution.
5. Protection against malformed or unexpected signaling messages.
6. File integrity verification using cryptographic hashes.
7. Safe file chunking and reassembly.
8. Transfer size and resource limits.
9. Protection against memory exhaustion and malformed file metadata.
10. Secure handling of connection credentials.
11. Proper cleanup of temporary data and connection resources.
12. Clear error handling without exposing secrets.

Do not treat DTLS encryption alone as proof that the intended recipient has been authenticated. Implement and document a separate peer authentication mechanism.

If additional end-to-end file encryption is implemented, use established Web Crypto API primitives and authenticated encryption. Never invent cryptographic algorithms.

Do not store private keys, connection secrets, or sensitive credentials in the GitHub repository.

## 6. Privacy Requirements

The application must not claim absolute anonymity.

Document clearly:

- What information is exchanged during connection establishment.
- Whether STUN servers are used.
- The possibility of IP-address exposure between peers.
- The difference between direct connections and TURN-relayed connections.
- What metadata may be visible to network infrastructure.
- What information the application itself stores locally.

Do not collect unnecessary user information.

Do not introduce hidden tracking, telemetry, or analytics.

Do not upload file contents to a centralized server.

## 7. User Interface and Design

Create a professional, modern, dark-themed interface inspired by cloud-drive applications.

The design should include:

- Clean dashboard.
- File upload and drag-and-drop area.
- Send and Receive sections.
- File selection and preview list.
- Active transfer list.
- Progress indicators.
- Connection status.
- Transfer history for the current session.
- Clear success and error messages.
- Responsive desktop and mobile layouts.

Use consistent typography, spacing, colors, icons, and component design.

Prioritize usability and clarity. Do not add unnecessary features or visual elements that are not part of the requirements.

## 8. Code Architecture

Organize the application into reusable components and separate modules.

Separate:

- UI components.
- File selection and management.
- WebRTC connection management.
- Signaling and negotiation.
- Peer authentication.
- File chunking and transfer.
- Encryption and integrity verification.
- Transfer state management.
- Error handling.
- Configuration.

Use strict TypeScript types.

Avoid unnecessary dependencies.

Write readable, maintainable code with meaningful names and comments for security-critical operations.

## 9. Testing Requirements

Test the actual application using two separate browser instances or devices.

Verify:

- Peer connection establishment.
- Peer authentication.
- Successful file transfers.
- Multiple-file transfers.
- Large-file transfers.
- File integrity after transfer.
- Encryption and connection security.
- Transfer cancellation.
- Disconnection and reconnection behavior.
- Invalid signaling data.
- Resource and file-size limits.
- Browser compatibility and error handling.

Do not report a test as successful unless it has actually been performed.

## 10. GitHub Pages Deployment

Configure:

- Vite production build.
- GitHub Actions workflow.
- Correct GitHub Pages base path.
- HTTPS deployment.
- Production environment configuration.
- Deployment and troubleshooting documentation.

Do not put secrets in GitHub Actions or repository files.

## 11. Development Workflow

Before implementation:

1. Inspect the repository and existing project structure.
2. Identify existing code that can be reused.
3. Prepare the architecture.
4. Explain the signaling approach and its limitations.
5. Identify any requirement that cannot be fulfilled under the infrastructure restrictions.

Then implement the application in organized stages.

After implementation:

1. Run the TypeScript checks.
2. Run linting and production builds.
3. Test the actual P2P connection and file transfers.
4. Fix errors.
5. Document setup, security, limitations, testing, and deployment.

Do not stop after creating the UI.

## Final Acceptance Criteria

The project is complete only when:

- Two separate users can establish a peer connection.
- Files transfer through WebRTC DataChannels rather than centralized file storage.
- The intended peer can be authenticated.
- File integrity is verified.
- Transfers show accurate progress and status.
- Users can cancel transfers.
- Security and privacy limitations are documented.
- The application builds successfully.
- GitHub Pages deployment is configured and tested.

**Important:** Never sacrifice security or misrepresent technical capabilities to make the application appear fully anonymous or automatically connected. If a requirement conflicts with the infrastructure restrictions, explain the conflict and wait for approval rather than silently adding a third-party service.
