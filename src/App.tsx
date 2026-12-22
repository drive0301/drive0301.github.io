import { lazy, Suspense, useEffect, useState } from 'react';
import { ConnectionPanel } from './components/ConnectionPanel';
import { Header } from './components/Header';
import { FileIcon, LockIcon, PadIcon } from './components/Icons';
import { NetworkSettingsDialog } from './components/NetworkSettingsDialog';
import { ReceivedList } from './components/ReceivedList';
import { SendPanel } from './components/SendPanel';
import { ActiveTransfers, TransferHistory } from './components/TransferList';
import { usePadView } from './pad/usePadView';
import { useSession } from './session/context';

/** The editor is loaded only when the Shared pad tab is first opened, so the page itself stays small. */
const SharedPad = lazy(() => import('./components/SharedPad'));

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tab, setTab] = useState<'files' | 'pad'>('files');

  // A file dropped outside the drop zone would otherwise make the browser navigate to it.
  useEffect(() => {
    const stop = (e: DragEvent) => {
      if (!(e.target instanceof Element && e.target.closest('.dropzone'))) e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  return (
    <div className="app">
      <Header />
      <main className={`layout layout-${tab}`}>
        <aside className="col-side">
          <ConnectionPanel onOpenSettings={() => setSettingsOpen(true)} />
        </aside>
        <div className="col-main">
          <div className="main-bar">
            <MainTabs tab={tab} onChange={setTab} />
            <SecureBadge />
          </div>
          {tab === 'files' ? (
            <div className="files-grid">
              <div className="files-col">
                <SendPanel />
                <ActiveTransfers />
              </div>
              <div className="files-col">
                <ReceivedList />
                <TransferHistory />
              </div>
            </div>
          ) : (
            <Suspense fallback={<section className="card pad-card pad-loading small muted">Loading the editor…</section>}>
              <SharedPad />
            </Suspense>
          )}
        </div>
      </main>
      <footer className="footer small muted">
        Direct browser-to-browser transfer · no accounts · no cloud storage · no tracking
        {location.protocol !== 'file:' && (
          <>
            {' · '}
            <a href="./git-io-offline.html" download="git-io-offline.html" data-testid="offline-download">
              Download the offline version
            </a>
          </>
        )}
      </footer>
      <NetworkSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}

/** Shown once the safety code is confirmed: what protects everything on this page. */
function SecureBadge() {
  const session = useSession();
  if (session.phase !== 'connected') return null;
  return (
    <span className="secure-badge" title="AES-256-GCM inside DTLS · keys from P-256 and ML-KEM-768 together" data-testid="secure-badge">
      <LockIcon size={14} />
      End-to-end encrypted · post-quantum
    </span>
  );
}

/** Files / Shared pad switch. A dot shows when the friend typed while you were on Files. */
function MainTabs({ tab, onChange }: { tab: 'files' | 'pad'; onChange: (tab: 'files' | 'pad') => void }) {
  const session = useSession();
  const pad = usePadView(session.pad);
  // When the person leaves the pad, remember the friend's last edit they saw.
  const [seenAt, setSeenAt] = useState(0);
  const unseen = tab !== 'pad' && pad.live && pad.remoteEditAt > seenAt;
  return (
    <div className="main-tabs" role="tablist" aria-label="View">
      <button type="button" role="tab" aria-selected={tab === 'files'} className="main-tab" onClick={() => {
          if (tab === 'pad') setSeenAt(pad.remoteEditAt);
          onChange('files');
        }} data-testid="tab-files">
        <FileIcon size={16} />
        Files
      </button>
      <button type="button" role="tab" aria-selected={tab === 'pad'} className="main-tab" onClick={() => onChange('pad')} data-testid="tab-pad">
        <PadIcon size={16} />
        Shared pad
        {unseen && <span className="main-tab-dot" aria-label="new changes" />}
      </button>
    </div>
  );
}
