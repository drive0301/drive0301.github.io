import { PUBLIC_STUN_SERVER } from '../config';
import { Dialog } from './Dialog';

export function PrivacyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} title="Privacy & security" onClose={onClose}>
      <div className="prose">
        <h3>What this app does</h3>
        <p>
          Files travel directly between the two browsers over an encrypted WebRTC connection (DTLS). They are never uploaded to this
          website, to GitHub, or to any storage service. No accounts, no analytics, no tracking.
        </p>

        <h3>What the codes contain</h3>
        <p>
          The invite and response codes contain technical connection details: a random session id, encryption key fingerprints, and the
          network addresses your browser can be reached at. Anyone who sees a code can learn those addresses. Codes never contain files.
        </p>

        <h3>The short-code server</h3>
        <p>
          Short codes use a small server that passes the two connection codes between you. It stores them encrypted with a key made
          from your short code, so it can’t read them, and deletes them after use or 15 minutes. Like any website it sees your IP
          address. Files never go through it. Use “long code instead” to skip it entirely.
        </p>

        <h3>Who sees your IP address</h3>
        <p>
          A direct connection means the other person’s browser learns your IP address, and you learn theirs. On the same network, browsers
          usually hide local addresses behind random <code>.local</code> names. If you turn on {PUBLIC_STUN_SERVER.label}, Google’s server
          also sees your public IP address. With your own TURN server and “Relay only”, the other person sees only the relay’s address.
        </p>

        <h3>Checking it’s really them</h3>
        <p>
          Encryption alone can’t prove who is on the other end: if someone changed the codes while they were being passed along, they
          could sit in the middle. That is why both screens show an 8-digit safety code. If the codes match when you compare them by voice
          or in person, nobody is in the middle. Files can’t be sent until both people confirm.
        </p>

        <h3>File integrity</h3>
        <p>
          Every file is checked with SHA-256 on both sides. A file that doesn’t match exactly is discarded and the transfer is shown as
          failed.
        </p>

        <h3>What is stored on this device</h3>
        <p>
          Received files are kept in this browser’s private storage until you save or delete them, or close the page. Your network
          settings (whether STUN is on, and a custom server address) are saved in this browser. Nothing else is stored. TURN passwords are
          never saved.
        </p>

        <h3>What this app is not</h3>
        <p>
          It is not an anonymity tool. Your internet provider and networks along the way can see that your device is exchanging
          encrypted traffic with another address, how much and when — but not the contents. Use a VPN or Tor-based tools if you need to
          hide that you are communicating.
        </p>
      </div>
    </Dialog>
  );
}
