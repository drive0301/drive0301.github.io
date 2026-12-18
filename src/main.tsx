import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { SessionContext } from './session/context';
import { SessionController } from './session/controller';
import './styles/app.css';

const controller = new SessionController();
void controller.init();

// Closing or leaving the page ends the connection and deletes temporary received data.
window.addEventListener('pagehide', () => controller.shutdown());
// If the browser restores this page from its back/forward cache, the old connection is gone: start fresh.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});

// Warn before closing the tab while files are moving.
window.addEventListener('beforeunload', (event) => {
  const { transfers, received } = controller.getSnapshot();
  const busy = transfers.some((t) => ['offered', 'active', 'verifying', 'queued'].includes(t.status));
  if (busy || received.length > 0) event.preventDefault();
});

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');
createRoot(root).render(
  <StrictMode>
    <SessionContext value={controller}>
      <App />
    </SessionContext>
  </StrictMode>,
);
