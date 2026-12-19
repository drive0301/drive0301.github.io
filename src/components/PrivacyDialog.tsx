import { PUBLIC_STUN_SERVER } from '../config';
import { Dialog } from './Dialog';

export function PrivacyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} title="Privacy & security" onClose={onClose}>
      <div className="prose">
        <h3>What this app does</h3>
        <p>
          Files travel directly between the two devices. They are never uploaded to this website, to GitHub, or to any storage service.
          No accounts, no analytics, no tracking, no logs. The makers of this app run no server and can see nothing.
        </p>
        <p>
          Everything is encrypted twice: WebRTC encrypts the connection, and inside that every file name, file piece and message is sealed
          again with AES-256-GCM, using keys made fresh for this connection and deleted when it ends. Messages and files are padded so their
          exact sizes are hidden.
        </p>

        <h3>The 8-character code</h3>
        <p>
          To find each other, the two devices use public meeting points (Nostr relays) for a few seconds. What they send there is locked
          with your code, so the meeting points can’t read it, and files never go through them. The meeting points do see both devices’ IP
          addresses, and that they met. Don’t want that? Use “Use long codes instead”: then no meeting point is used at all.
        </p>

        <h3>Checking it’s really them</h3>
        <p>
          Both screens show an 8-digit safety number. Read it to each other on a call or in person. If it matches, nobody is in the middle,
          not even someone who guessed your code. Files can’t be sent until both people confirm.
        </p>

        <h3>Who sees your IP address</h3>
        <p>
          The other person, because files go straight to them. The meeting points. And {PUBLIC_STUN_SERVER.label} (on by default, needed for
          connections between different networks and countries). With your own TURN server and “Relay only”, the other person sees only the
          relay’s address.
        </p>

        <h3>What the network can see</h3>
        <p>
          Your Wi-Fi, office or school network and your internet provider can see which websites you load and that your device exchanged
          encrypted data with another address, but not file names or contents. Turn on “Hide when files are sent” once connected, and they
          can’t tell when you send files or how big they are either.
        </p>

        <h3>Photos</h3>
        <p>
          Phone photos hide your location, phone model and date inside the file. “Remove hidden photo info” (on by default) takes that out
          before sending.
        </p>

        <h3>What is kept on this device</h3>
        <p>
          Received files stay inside the app, encrypted with a key that exists only while this page is open. They are deleted when you close
          the page. Downloading a file saves a normal copy in your Downloads folder. “Wipe all” deletes everything at once. Copied codes are
          cleared from the clipboard after a minute. Network settings are saved only if you change them.
        </p>

        <h3>Limits</h3>
        <p>
          No website can hide that your device connected to another one, or hide anything from the administrator of the computer itself.
          On a school or office computer, use your own device instead.
        </p>
      </div>
    </Dialog>
  );
}
