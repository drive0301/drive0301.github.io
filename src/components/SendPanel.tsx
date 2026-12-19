import { useId, useRef, useState, type DragEvent } from 'react';
import { formatBytes } from '../lib/bytes';
import { useController, useSession } from '../session/context';
import { fileTypeLabel, FileKindIcon } from './fileKind';
import { SendIcon, UploadIcon, XIcon } from './Icons';

export function SendPanel() {
  const session = useSession();
  const controller = useController();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [folderNote, setFolderNote] = useState<string | null>(null);
  const hintId = useId();
  const connected = session.phase === 'connected';
  const total = session.queue.reduce((sum, item) => sum + item.file.size, 0);

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const files: File[] = [];
    let folders = 0;
    for (const item of event.dataTransfer.items) {
      if (item.kind !== 'file') continue;
      // Folders show up as zero-byte "files" that cannot be read; skip them.
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry?.isDirectory) {
        folders++;
        continue;
      }
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    setFolderNote(folders > 0 ? 'Folders can’t be sent directly. Open the folder and drop the files, or send a .zip.' : null);
    if (files.length > 0) controller.addFiles(files);
  }

  return (
    <section className="card" aria-labelledby="send-title">
      <header className="card-head">
        <SendIcon />
        <h2 id="send-title">Send files</h2>
      </header>

      <div
        className={`dropzone${dragging ? ' dropzone-active' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <UploadIcon size={28} />
        <p className="dropzone-title">Drop files here</p>
        <p className="small muted">or</p>
        <button type="button" className="btn btn-secondary" onClick={() => inputRef.current?.click()}>
          Choose files
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          data-testid="file-input"
          onChange={(e) => {
            const files = e.target.files ? [...e.target.files] : [];
            if (files.length > 0) controller.addFiles(files);
            e.target.value = '';
          }}
        />
        <p className="small muted">Files are read from your device only while they are being sent. Nothing is uploaded to a server.</p>
      </div>

      <label className="toggle-row">
        <input
          type="checkbox"
          checked={session.stripPhotoInfo}
          onChange={(e) => controller.setStripPhotoInfo(e.target.checked)}
          data-testid="strip-photo-info"
        />
        <span>
          <strong>Remove hidden photo info</strong>
          <span className="small muted"> Location, camera and dates are removed from JPEG, PNG and WebP photos. Other files are sent unchanged.</span>
        </span>
      </label>
      {session.preparing && (
        <p className="status-line small">
          <span className="spinner" aria-hidden="true" /> Removing hidden photo info…
        </p>
      )}

      {(folderNote ?? session.queueMessage) && (
        <p className="inline-error" role="alert">
          {folderNote ?? session.queueMessage}
        </p>
      )}

      {session.queue.length > 0 && (
        <>
          <ul className="file-list" aria-label="Files ready to send" data-testid="send-queue">
            {session.queue.map(({ id, file }) => (
              <li key={id} className="file-row">
                <span className="file-icon">
                  <FileKindIcon name={file.name} mime={file.type} />
                </span>
                <span className="file-main">
                  <span className="file-name" title={file.name}>
                    {file.name}
                  </span>
                  <span className="file-meta">
                    {formatBytes(file.size)} · {fileTypeLabel(file.name, file.type)}
                  </span>
                </span>
                <button type="button" className="icon-btn" onClick={() => controller.removeQueued(id)} aria-label={`Remove ${file.name}`}>
                  <XIcon size={16} />
                </button>
              </li>
            ))}
          </ul>
          <div className="queue-foot">
            <span className="small muted">
              {session.queue.length} file{session.queue.length === 1 ? '' : 's'} · {formatBytes(total)}
            </span>
            <div className="button-row">
              <button type="button" className="btn btn-ghost" onClick={() => controller.clearQueue()}>
                Clear
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!connected}
                aria-describedby={connected ? undefined : hintId}
                onClick={() => void controller.sendQueued()}
                data-testid="send-files"
              >
                <SendIcon /> Send {session.queue.length === 1 ? 'file' : `${session.queue.length} files`}
              </button>
            </div>
          </div>
          {!connected && (
            <p className="small muted" id={hintId}>
              Connect and verify the other device first. Your selection will wait here.
            </p>
          )}
        </>
      )}
    </section>
  );
}
