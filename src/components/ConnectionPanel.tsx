import { useState } from 'react';
import { PUBLIC_STUN_SERVER } from '../config';
import { formatDuration } from '../lib/bytes';
import { useController, useSession } from '../session/context';
import type { Snapshot } from '../session/controller';
import type { RouteInfo } from '../webrtc/routeInfo';
import { CodeBox, PasteBox } from './CodeBox';
import { useNow } from './hooks';
import { InfoIcon, LinkIcon, SettingsIcon, ShieldIcon, XIcon } from './Icons';
import { SafetyCheck } from './SafetyCheck';

export function ConnectionPanel({ onOpenSettings }: { onOpenSettings: () => void }) {
  const session = useSession();
  return (
    <section className="card connection" aria-labelledby="connection-title">
      <header className="card-head">
        <LinkIcon />
        <h2 id="connection-title">Connection</h2>
      </header>
      {session.connectionMessage && <ConnectionMessage message={session.connectionMessage} />}
      <ConnectionBody session={session} />
      <NetworkSummary session={session} onOpenSettings={onOpenSettings} />
    </section>
  );
}

function ConnectionMessage({ message }: { message: NonNullable<Snapshot['connectionMessage']> }) {
  const controller = useController();
  return (
    <div className={`banner ${message.kind === 'error' ? 'banner-error' : 'banner-info'}`} role={message.kind === 'error' ? 'alert' : 'status'}>
      <p>{message.text}</p>
      <button type="button" className="icon-btn" onClick={() => controller.dismissMessage()} aria-label="Dismiss message">
        <XIcon size={16} />
      </button>
    </div>
  );
}

function ConnectionBody({ session }: { session: Snapshot }) {
  switch (session.phase) {
    case 'idle':
    case 'joining':
      // Same component for both phases so the join form (and any error about
      // the pasted code) stays on screen while the invite is checked.
      return <IdleChoice />;
    case 'creating-invite':
      return <Busy text="Preparing your invite… (finding this device’s network addresses)" />;
    case 'awaiting-response':
      return <InviteFlow session={session} />;
    case 'awaiting-connection':
      return <ResponseFlow session={session} />;
    case 'connecting':
      return <Busy text="Connecting… finding a network path and setting up encryption." cancellable />;
    case 'verifying':
      return <Verifying session={session} />;
    case 'connected':
      return <Connected session={session} />;
  }
}

function IdleChoice() {
  const controller = useController();
  const [mode, setMode] = useState<'choose' | 'join'>('choose');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (mode === 'join') {
    return (
      <div className="step-block">
        <p className="step-title">
          <span className="step-num">1</span> Paste the invite code you received
        </p>
        <PasteBox
          label="Invite code"
          placeholder="P2PD1.…"
          buttonLabel="Join"
          busy={busy}
          error={error}
          testId="invite-input"
          onSubmit={(code) => {
            setBusy(true);
            setError(null);
            void controller.joinWithInvite(code).then((problem) => {
              setBusy(false);
              setError(problem);
            });
          }}
        />
        <button type="button" className="btn btn-ghost" onClick={() => setMode('choose')}>
          Back
        </button>
      </div>
    );
  }

  return (
    <div className="step-block">
      <p className="lead">
        Files go straight from one browser to the other. One person creates an invite; the other person joins with it.
      </p>
      <div className="choice-grid">
        <button type="button" className="choice" onClick={() => void controller.createInvite()} data-testid="create-invite">
          <span className="choice-title">Create invite</span>
          <span className="choice-sub">You’ll get a code to send to the other person.</span>
        </button>
        <button type="button" className="choice" onClick={() => setMode('join')} data-testid="join-invite">
          <span className="choice-title">Join with invite</span>
          <span className="choice-sub">Someone sent you an invite code.</span>
        </button>
      </div>
      <p className="small muted">Either person can send and receive files once connected.</p>
    </div>
  );
}

function InviteFlow({ session }: { session: Snapshot }) {
  const controller = useController();
  const now = useNow(1000);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remaining = session.inviteExpiresAt ? Math.max(0, (session.inviteExpiresAt - now) / 1000) : null;

  return (
    <div className="step-block">
      <p className="status-line muted" data-testid="connection-state">
        <span className="dot dot-waiting" aria-hidden="true" /> Not connected yet
      </p>
      <p className="step-title">
        <span className="step-num">1</span> Send this invite code to the other person
      </p>
      {session.inviteCode && <CodeBox label="Your invite code" code={session.inviteCode} testId="invite-code" />}
      {remaining !== null && <p className="small muted">Expires in {formatDuration(remaining)}. It works for one connection only.</p>}
      <p className="step-title">
        <span className="step-num">2</span> Paste the response code they send back
      </p>
      <PasteBox
        label="Response code"
        placeholder="P2PD1.…"
        buttonLabel="Connect"
        busy={busy}
        error={error}
        testId="response-input"
        onSubmit={(code) => {
          setBusy(true);
          setError(null);
          void controller.submitResponse(code).then((problem) => {
            setBusy(false);
            setError(problem);
          });
        }}
      />
      <CancelButton />
    </div>
  );
}

function ResponseFlow({ session }: { session: Snapshot }) {
  return (
    <div className="step-block">
      <p className="status-line muted" data-testid="connection-state">
        <span className="dot dot-waiting" aria-hidden="true" /> Not connected yet
      </p>
      <p className="step-title">
        <span className="step-num">2</span> Send this response code back to the person who invited you
      </p>
      {session.responseCode && <CodeBox label="Your response code" code={session.responseCode} testId="response-code" />}
      <p className="status-line">
        <span className="spinner" aria-hidden="true" /> Waiting for them to paste it and connect…
      </p>
      <CancelButton />
    </div>
  );
}

function Verifying({ session }: { session: Snapshot }) {
  const controller = useController();
  return (
    <div className="step-block">
      <p className="status-line" data-testid="connection-state">
        <span className="dot dot-verifying" aria-hidden="true" /> Connected · not verified yet
      </p>
      <SafetyCheck auth={session.auth} onConfirm={() => controller.confirmSafetyCode()} onReject={() => controller.rejectSafetyCode()} />
      <CancelButton />
    </div>
  );
}

function Connected({ session }: { session: Snapshot }) {
  const controller = useController();
  return (
    <div className="step-block">
      <p className="status-line" data-testid="connection-state">
        {session.unstable ? (
          <>
            <span className="dot dot-warn" aria-hidden="true" /> Connection unstable · trying to recover…
          </>
        ) : (
          <>
            <span className="dot dot-ok" aria-hidden="true" /> Connected · verified
          </>
        )}
      </p>
      <dl className="facts">
        <div>
          <dt>Route</dt>
          <dd data-testid="route">{routeLabel(session.route)}</dd>
        </div>
        <div>
          <dt>Encryption</dt>
          <dd>{encryptionLabel(session.route)}</dd>
        </div>
        <div>
          <dt>Peer identity</dt>
          <dd>
            <ShieldIcon size={14} /> Verified by safety code
          </dd>
        </div>
      </dl>
      <button type="button" className="btn btn-ghost" onClick={() => controller.cancelConnection()} data-testid="disconnect">
        Disconnect
      </button>
    </div>
  );
}

function routeLabel(route: RouteInfo | null): string {
  if (!route) return 'Checking…';
  const proto = route.protocol ? ` · ${route.protocol.toUpperCase()}` : '';
  switch (route.kind) {
    case 'local':
      return `Direct, peer-to-peer${proto}`;
    case 'internet':
      return `Direct across networks (address found via STUN)${proto}`;
    case 'relay':
      return `Relayed through your TURN server${proto} (it sees encrypted data only)`;
    case 'unknown':
      return 'Direct, peer-to-peer (details not reported by this browser)';
  }
}

function encryptionLabel(route: RouteInfo | null): string {
  const parts = ['DTLS'];
  if (route?.tlsVersion) parts.push(tlsVersionName(route.tlsVersion));
  if (route?.dtlsCipher) parts.push(route.dtlsCipher);
  return parts.join(' · ');
}

function tlsVersionName(hex: string): string {
  const names: Record<string, string> = { FEFD: '1.2', FEFC: '1.3' };
  return names[hex.toUpperCase()] ? `v${names[hex.toUpperCase()]!}` : hex;
}

function Busy({ text, cancellable }: { text: string; cancellable?: boolean }) {
  return (
    <div className="step-block" aria-live="polite">
      <p className="status-line" data-testid="connection-state">
        <span className="spinner" aria-hidden="true" /> {text}
      </p>
      {cancellable && <CancelButton />}
    </div>
  );
}

function CancelButton() {
  const controller = useController();
  return (
    <button type="button" className="btn btn-ghost" onClick={() => controller.cancelConnection()}>
      Cancel
    </button>
  );
}

function NetworkSummary({ session, onOpenSettings }: { session: Snapshot; onOpenSettings: () => void }) {
  const { settings } = session;
  const servers: string[] = [];
  if (settings.usePublicStun && !settings.relayOnly) servers.push(PUBLIC_STUN_SERVER.label);
  if (settings.customServerUrl.trim()) servers.push(settings.customServerUrl.trim().split(':')[0]!.toUpperCase().startsWith('TURN') ? 'your TURN server' : 'your STUN server');
  const text = servers.length === 0 ? 'Same local network only (no STUN or TURN server)' : `Using ${servers.join(' and ')}`;
  return (
    <footer className="network-summary">
      <InfoIcon size={16} />
      <span className="small">{text}</span>
      <button type="button" className="link-btn" onClick={onOpenSettings} disabled={session.phase !== 'idle'} title={session.phase !== 'idle' ? 'Disconnect to change network settings' : undefined}>
        <SettingsIcon size={14} /> Network settings
      </button>
    </footer>
  );
}
