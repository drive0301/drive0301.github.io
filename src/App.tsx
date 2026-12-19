import { useEffect, useState } from 'react';
import { ConnectionPanel } from './components/ConnectionPanel';
import { Header } from './components/Header';
import { NetworkSettingsDialog } from './components/NetworkSettingsDialog';
import { PrivacyDialog } from './components/PrivacyDialog';
import { ReceivedList } from './components/ReceivedList';
import { SendPanel } from './components/SendPanel';
import { TransferList } from './components/TransferList';

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);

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
      <Header onOpenPrivacy={() => setPrivacyOpen(true)} />
      <main className="layout">
        <div className="col-side">
          <ConnectionPanel onOpenSettings={() => setSettingsOpen(true)} />
        </div>
        <div className="col-main">
          <SendPanel />
          <TransferList />
          <ReceivedList />
        </div>
      </main>
      <footer className="footer small muted">
        Direct browser-to-browser transfer · no accounts · no cloud storage · no tracking
        {location.protocol !== 'file:' && (
          <>
            {' · '}
            <a href="./p2p-drive-offline.html" download="p2p-drive-offline.html" data-testid="offline-download">
              Download the offline version
            </a>
          </>
        )}
      </footer>
      <NetworkSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <PrivacyDialog open={privacyOpen} onClose={() => setPrivacyOpen(false)} />
    </div>
  );
}
