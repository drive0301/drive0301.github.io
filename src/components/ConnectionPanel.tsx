import { useId, useState } from 'react';
import { PUBLIC_STUN_SERVER, TURN_SERVICE } from '../config';
import { formatDuration } from '../lib/bytes';
import { useController, useSession } from '../session/context';
import type { Snapshot } from '../session/controller';
import type { RouteInfo } from '../webrtc/routeInfo';
import { CodeBox, PasteBox } from './CodeBox';
import { useNow } from './hooks';
import { CheckIcon, CopyIcon, InfoIcon, LinkIcon, SettingsIcon, ShieldIcon, XIcon } from './Icons';
import { copyThenForget } from '../lib/clipboard';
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
      return <IdleChoice />;
    case 'joining':
      // Short code: the invite arrived through the meeting points.
      if (session.shortCode) return <Finding session={session} text="Found the other device. Preparing the connection…" />;
      // Long code: same component as idle so the join form (and any error
      // about the pasted code) stays on screen while the invite is checked.
      return <IdleChoice />;
    case 'finding':
      return <Finding session={session} text="Looking for the other device…" />;
    case 'creating-invite':
      return <Busy text="Preparing your code… (finding this device’s network addresses)" cancellable />;
    case 'awaiting-response':
      return session.shortCode ? <ShortCodeHost session={session} /> : <InviteFlow session={session} />;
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
  const [mode, setMode] = useState<'choose' | 'enter-code' | 'long' | 'long-join'>('choose');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (mode === 'enter-code') {
    return (
      <div className="step-block">
        <p className="step-title">
          <span className="step-num">1</span> Type the code the other person told you
        </p>
        <ShortCodeInput
          busy={busy}
          error={error}
          onSubmit={(code) => {
            setBusy(true);
            setError(null);
            void controller.joinWithShortCode(code).then((problem) => {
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

  if (mode === 'long-join') {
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
        <button type="button" className="btn btn-ghost" onClick={() => setMode('long')}>
          Back
        </button>
      </div>
    );
  }

  if (mode === 'long') {
    return (
      <div className="step-block">
        <p className="lead">
          Long codes need no meeting point at all: you copy a long code to the other person, and they send one back.
        </p>
        <div className="choice-grid">
          <button type="button" className="choice" onClick={() => void controller.createInvite()} data-testid="create-invite">
            <span className="choice-title">Create invite</span>
            <span className="choice-sub">You’ll get a long code to send to the other person.</span>
          </button>
          <button type="button" className="choice" onClick={() => setMode('long-join')} data-testid="join-invite">
            <span className="choice-title">Join with invite</span>
            <span className="choice-sub">Someone sent you a long invite code.</span>
          </button>
        </div>
        <button type="button" className="link-btn" onClick={() => setMode('choose')} data-testid="use-short-codes">
          Back to short codes
        </button>
      </div>
    );
  }

  return (
    <div className="step-block">
      <p className="lead">
        Files go straight from one device to the other. One person creates a code and says it on the phone; the other person types it.
      </p>
      <div className="choice-grid">
        <button type="button" className="choice" onClick={() => void controller.createShortCode()} data-testid="create-code">
          <span className="choice-title">Create code</span>
          <span className="choice-sub">You’ll get an 8-character code to tell the other person.</span>
        </button>
        <button type="button" className="choice" onClick={() => setMode('enter-code')} data-testid="join-code">
          <span className="choice-title">Enter code</span>
          <span className="choice-sub">Someone told you a code.</span>
        </button>
      </div>
      <p className="small muted">Either person can send and receive files once connected.</p>
      {TURN_SERVICE && <PrivateRouteToggle />}
      <button type="button" className="link-btn" onClick={() => setMode('long')} data-testid="use-long-codes">
        Use long codes instead (no meeting point)
      </button>
    </div>
  );
}

function PrivateRouteToggle() {
  const session = useSession();
  const controller = useController();
  return (
    <label className="toggle-row">
      <input
        type="checkbox"
        checked={session.settings.privateRoute}
        onChange={(e) => controller.updateSettings({ ...session.settings, privateRoute: e.target.checked })}
        data-testid="private-route-quick"
      />
      <span>
        <strong>Private route</strong>
        <span className="small muted"> Hide my IP address from the other person (goes through a relay, a bit slower).</span>
      </span>
    </label>
  );
}

function ShortCodeInput({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (code: string) => void }) {
  const [value, setValue] = useState('');
  const id = useId();
  const errorId = useId();
  return (
    <form
      className="short-code-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value);
      }}
    >
      <label className="field-label" htmlFor={id}>
        Code
      </label>
      <div className="short-code-row">
        <input
          id={id}
          className="short-code-input"
          value={value}
          onChange={(e) => setValue(e.target.value.toUpperCase())}
          placeholder="K7M2-9QXA"
          maxLength={16}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          data-testid="short-code-input"
        />
        <button type="submit" className="btn btn-primary" disabled={busy || value.trim().length === 0} data-testid="short-code-connect">
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </div>
      {error && (
        <p className="inline-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function ShortCodeHost({ session }: { session: Snapshot }) {
  const now = useNow(1000);
  const [copied, setCopied] = useState(false);
  const remaining = session.inviteExpiresAt ? Math.max(0, (session.inviteExpiresAt - now) / 1000) : null;
  const code = session.shortCode ?? '';
  return (
    <div className="step-block">
      <p className="status-line muted" data-testid="connection-state">
        <span className="dot dot-waiting" aria-hidden="true" /> Not connected yet
      </p>
      <p className="step-title">
        <span className="step-num">1</span> Tell this code to the other person
      </p>
      <p className="short-code" data-testid="short-code" aria-label={`Your code: ${code.split('').join(' ')}`}>
        {code}
      </p>
      <div className="codebox-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            void copyThenForget(code).then((ok) => {
              setCopied(ok);
              setTimeout(() => setCopied(false), 2500);
            });
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />} {copied ? 'Copied' : 'Copy'}
        </button>
        {remaining !== null && <span className="small muted">Works once · expires in {formatDuration(remaining)}</span>}
      </div>
      <p className="small muted">Say it on a call, or send it in a message. It is only a meeting place: the safety number you compare next is what proves it’s really them.</p>
      <p className="status-line">
        <span className="spinner" aria-hidden="true" /> Waiting for them to type it…
      </p>
      <RelayLine session={session} />
      <CancelButton />
    </div>
  );
}

function Finding({ session, text }: { session: Snapshot; text: string }) {
  return (
    <div className="step-block" aria-live="polite">
      <p className="status-line" data-testid="connection-state">
        <span className="spinner" aria-hidden="true" /> {text}
      </p>
      {session.shortCode && <p className="small muted">Code {session.shortCode}</p>}
      <RelayLine session={session} />
      <CancelButton />
    </div>
  );
}

function RelayLine({ session }: { session: Snapshot }) {
  if (!session.relays) return null;
  const { connected, total } = session.relays;
  return (
    <p className="small muted" data-testid="relay-status">
      Meeting points reachable: {connected} of {total}
    </p>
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
          <dd data-testid="inner-encryption">+ AES-256-GCM · keys from P-256 and ML-KEM-768 (post-quantum)</dd>
        </div>
        <div>
          <dt>Peer identity</dt>
          <dd>
            <ShieldIcon size={14} /> Verified by safety code
          </dd>
        </div>
      </dl>
      <label className="toggle-row">
        <input type="checkbox" checked={session.cover.local} onChange={(e) => controller.setCoverTraffic(e.target.checked)} data-testid="cover-traffic" />
        <span>
          <strong>Hide when files are sent</strong>
          <span className="small muted">
            {' '}
            Keeps a steady encrypted stream in both directions, so the network can’t tell when or how much you send. Uses about 1.8 GB per hour while connected; transfers run at up to 512 KB/s.
          </span>
        </span>
      </label>
      {session.cover.active && (
        <p className="small" data-testid="cover-active">
          <ShieldIcon size={12} /> Constant stream is on{session.cover.remote && !session.cover.local ? ' (the other person turned it on)' : ''}.
        </p>
      )}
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
      return `Through the relay${proto} (it sees encrypted data only)`;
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
  if (settings.usePublicStun && !settings.relayOnly && !settings.privateRoute) servers.push(PUBLIC_STUN_SERVER.label);
  if (TURN_SERVICE && settings.useBuiltInRelay && !settings.privateRoute) servers.push('a relay if needed');
  if (settings.customServerUrl.trim()) servers.push(settings.customServerUrl.trim().split(':')[0]!.toUpperCase().startsWith('TURN') ? 'your TURN server' : 'your STUN server');
  const text = settings.privateRoute
    ? 'Private route: everything goes through the relay; the other person can’t see your IP address'
    : servers.length === 0
      ? 'Same local network only (STUN is off)'
      : `Using ${servers.join(' and ')}`;
  return (
    <footer className="network-summary">
      {settings.privateRoute ? <ShieldIcon size={16} /> : <InfoIcon size={16} />}
      <span className="small" data-testid="network-summary">
        {text}
      </span>
      <button type="button" className="link-btn" onClick={onOpenSettings} disabled={session.phase !== 'idle'} title={session.phase !== 'idle' ? 'Disconnect to change network settings' : undefined}>
        <SettingsIcon size={14} /> Network settings
      </button>
    </footer>
  );
}
