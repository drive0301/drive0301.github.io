import { APP_NAME } from '../config';
import { useController, useSession } from '../session/context';
import type { Phase } from '../session/controller';
import { ShieldIcon } from './Icons';

const STATUS: Record<Phase, { text: string; tone: 'off' | 'wait' | 'warn' | 'ok' }> = {
  idle: { text: 'Not connected', tone: 'off' },
  'creating-invite': { text: 'Not connected · preparing invite', tone: 'wait' },
  'awaiting-response': { text: 'Not connected · waiting for response', tone: 'wait' },
  joining: { text: 'Not connected · reading invite', tone: 'wait' },
  finding: { text: 'Not connected · looking for the other device', tone: 'wait' },
  'awaiting-connection': { text: 'Not connected · waiting for peer', tone: 'wait' },
  connecting: { text: 'Connecting…', tone: 'wait' },
  verifying: { text: 'Connected · verify safety code', tone: 'warn' },
  connected: { text: 'Connected · verified', tone: 'ok' },
};

export function Header({ onOpenPrivacy }: { onOpenPrivacy: () => void }) {
  const session = useSession();
  const controller = useController();
  const status = session.unstable && session.phase === 'connected' ? { text: 'Connection unstable', tone: 'warn' as const } : STATUS[session.phase];
  return (
    <header className="topbar">
      <div className="brand">
        <img src="./favicon.svg" alt="" width={28} height={28} />
        <span>{APP_NAME}</span>
      </div>
      <div className={`pill pill-${status.tone}`} role="status" data-testid="status-pill">
        <span className="pill-dot" aria-hidden="true" />
        {status.text}
      </div>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenPrivacy}>
        <ShieldIcon size={16} /> <span className="hide-sm">Privacy &amp; security</span>
      </button>
      <button
        type="button"
        className="btn btn-danger btn-sm"
        onClick={() => void controller.panic()}
        title="Disconnect and delete everything right now: connection, keys, received files, codes and saved settings"
        data-testid="panic"
      >
        Wipe all
      </button>
    </header>
  );
}
