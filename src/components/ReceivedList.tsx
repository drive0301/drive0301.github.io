import { formatBytes } from '../lib/bytes';
import { useController, useSession } from '../session/context';
import { fileTypeLabel, FileKindIcon } from './fileKind';
import { DownloadIcon, InboxIcon, ShieldIcon, TrashIcon } from './Icons';

export function ReceivedList() {
  const session = useSession();
  const controller = useController();
  return (
    <section className="card" aria-labelledby="received-title">
      <header className="card-head">
        <InboxIcon />
        <h2 id="received-title">Received files</h2>
        {session.received.length > 0 && <span className="count">{session.received.length}</span>}
      </header>
      {session.received.length === 0 ? (
        <p className="empty">
          Files the other person sends you appear here after their SHA-256 check passes.
          {session.storage &&
            ` Up to ${formatBytes(session.storage.maxFileBytes)} per file${session.storage.mode === 'disk' ? ', stored in this browser’s private storage until you download them' : ', held in memory (this browser has no private disk storage)'}.`}
        </p>
      ) : (
        <>
          <ul className="file-list" data-testid="received-files">
            {session.received.map((file) => (
              <li key={file.id} className="file-row" data-testid="received-row">
                <span className="file-icon">
                  <FileKindIcon name={file.name} mime={file.mime} />
                </span>
                <span className="file-main">
                  <span className="file-name" title={file.name} data-testid="received-name">
                    {file.name}
                  </span>
                  <span className="file-meta">
                    {formatBytes(file.size)} · {fileTypeLabel(file.name, file.mime)} ·{' '}
                    <span className="verified">
                      <ShieldIcon size={12} /> SHA-256 verified
                    </span>
                  </span>
                </span>
                <div className="row-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void controller.downloadReceived(file.id)} data-testid="download">
                    <DownloadIcon size={16} /> Save
                  </button>
                  <button type="button" className="icon-btn" onClick={() => controller.removeReceived(file.id)} aria-label={`Delete ${file.name} from this page`}>
                    <TrashIcon size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="small muted">Only save files from people you trust. Received files are never opened by this page.</p>
        </>
      )}
    </section>
  );
}
