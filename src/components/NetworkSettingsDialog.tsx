import { useState } from 'react';
import { PUBLIC_STUN_SERVER, TURN_SERVICE } from '../config';
import { useController, useSession } from '../session/context';
import { isTurnUrl, type NetworkSettings } from '../webrtc/iceConfig';
import { Dialog } from './Dialog';

export function NetworkSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const session = useSession();
  // Remount the form each time the dialog opens so it starts from the saved settings.
  return (
    <Dialog open={open} title="Network settings" onClose={onClose}>
      {open && <SettingsForm initial={session.settings} onClose={onClose} />}
    </Dialog>
  );
}

function SettingsForm({ initial, onClose }: { initial: NetworkSettings; onClose: () => void }) {
  const controller = useController();
  const [draft, setDraft] = useState<NetworkSettings>(initial);
  const [error, setError] = useState<string | null>(null);
  const turn = isTurnUrl(draft.customServerUrl);
  const update = (patch: Partial<NetworkSettings>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault();
        const problem = controller.updateSettings(draft);
        setError(problem);
        if (!problem) onClose();
      }}
    >
      <p className="small">
        These settings decide how this device reaches the other one. Files always stay encrypted, whatever you choose.
      </p>

      {TURN_SERVICE && (
        <label className="check">
          <input
            type="checkbox"
            checked={draft.privateRoute}
            onChange={(e) => update({ privateRoute: e.target.checked })}
            data-testid="private-route"
          />
          <span>
            <strong>Private route</strong>
            <span className="small muted block">
              Send everything through the relay ({TURN_SERVICE.label}), like a VPN for this app. The other person never sees your IP
              address, and your network sees only a connection to the relay. A bit slower. The relay sees IP addresses and how much data
              passes, but never your files: they stay encrypted. To hide both people’s addresses, both turn this on.
            </span>
          </span>
        </label>
      )}

      {TURN_SERVICE && !draft.privateRoute && (
        <label className="check">
          <input
            type="checkbox"
            checked={draft.useBuiltInRelay}
            onChange={(e) => update({ useBuiltInRelay: e.target.checked })}
            data-testid="use-built-in-relay"
          />
          <span>
            <strong>Use the relay when a direct connection is blocked</strong>
            <span className="small muted block">
              Some school, office and mobile networks block direct connections. Then the encrypted data goes through {TURN_SERVICE.label}
              instead. Direct connections are always tried first.
            </span>
          </span>
        </label>
      )}

      <label className="check">
        <input type="checkbox" checked={draft.usePublicStun} onChange={(e) => update({ usePublicStun: e.target.checked })} data-testid="use-stun" />
        <span>
          <strong>Use {PUBLIC_STUN_SERVER.label}</strong> <code>{PUBLIC_STUN_SERVER.url}</code>
          {draft.privateRoute && <span className="small muted"> (not used with Private route)</span>}
          <span className="small muted block">
            Helps devices on different networks find each other. The STUN server (run by Google) sees each device’s public IP address
            but never your files or codes. Turned off, only devices on the same local network can connect.
          </span>
        </span>
      </label>

      <fieldset className="fieldset">
        <legend>Your own STUN or TURN server (optional)</legend>
        <label className="field">
          <span className="field-label">Server address</span>
          <input
            type="text"
            inputMode="url"
            placeholder="turn:turn.example.org:3478"
            value={draft.customServerUrl}
            onChange={(e) => update({ customServerUrl: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        {turn && (
          <div className="field-pair">
            <label className="field">
              <span className="field-label">Username</span>
              <input type="text" value={draft.customUsername} onChange={(e) => update({ customUsername: e.target.value })} autoComplete="off" />
            </label>
            <label className="field">
              <span className="field-label">Password</span>
              <input type="password" value={draft.customCredential} onChange={(e) => update({ customCredential: e.target.value })} autoComplete="off" />
            </label>
          </div>
        )}
        {turn && (
          <label className="check">
            <input type="checkbox" checked={draft.relayOnly} onChange={(e) => update({ relayOnly: e.target.checked })} />
            <span>
              <strong>Relay only</strong>
              <span className="small muted block">
                Always go through the TURN server, so the other person never learns your IP address. The relay sees encrypted data only.
              </span>
            </span>
          </label>
        )}
        <p className="small muted">TURN usernames and passwords are kept in memory only and are forgotten when you close the page.</p>
      </fieldset>

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="button-row end">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="save-settings">
          Save
        </button>
      </div>
    </form>
  );
}
