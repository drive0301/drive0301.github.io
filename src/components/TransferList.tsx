import { formatBytes, formatDuration, formatRate } from '../lib/bytes';
import { useController, useSession } from '../session/context';
import { FINAL_STATUSES, type TransferView } from '../transfer/manager';
import { fileTypeLabel, FileKindIcon } from './fileKind';
import { CheckIcon, ClockIcon, DownloadIcon, ShieldIcon, UploadIcon, XIcon } from './Icons';

export function ActiveTransfers() {
  const session = useSession();
  const controller = useController();
  const active = session.transfers.filter((t) => !FINAL_STATUSES.has(t.status));

  return (
    <section className="card" aria-labelledby="active-title">
        <header className="card-head">
          <UploadIcon />
          <h2 id="active-title">Active transfers</h2>
          {active.length > 0 && <span className="count">{active.length}</span>}
        </header>
        {active.length === 0 ? (
          <p className="empty">No transfers in progress.</p>
        ) : (
          <ul className="file-list" data-testid="active-transfers">
            {active.map((t) => (
              <ActiveRow key={t.id} transfer={t} onCancel={() => controller.cancelTransfer(t.id)} />
            ))}
          </ul>
        )}
    </section>
  );
}

export function TransferHistory() {
  const session = useSession();
  const controller = useController();
  const history = session.transfers.filter((t) => FINAL_STATUSES.has(t.status)).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));

  return (
    <section className="card" aria-labelledby="history-title">
        <header className="card-head">
          <ClockIcon />
          <h2 id="history-title">History</h2>
          <span className="muted small">this session only</span>
          {history.length > 0 && (
            <button type="button" className="link-btn push-right" onClick={() => controller.clearFinishedTransfers()}>
              Clear
            </button>
          )}
        </header>
        {history.length === 0 ? (
          <p className="empty">Finished, failed and cancelled transfers appear here. Nothing is kept after you close the page.</p>
        ) : (
          <ul className="file-list" data-testid="history">
            {history.map((t) => (
              <HistoryRow key={t.id} transfer={t} />
            ))}
          </ul>
        )}
    </section>
  );
}

const STATUS_TEXT: Record<TransferView['status'], string> = {
  queued: 'Waiting',
  offered: 'Waiting for the other device…',
  active: '',
  verifying: 'Verifying SHA-256…',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  rejected: 'Declined',
};

function ActiveRow({ transfer: t, onCancel }: { transfer: TransferView; onCancel: () => void }) {
  const percent = t.size === 0 ? (t.status === 'verifying' ? 100 : 0) : Math.min(100, (t.bytes / t.size) * 100);
  const sending = t.direction === 'send';
  return (
    <li className="file-row transfer-row" data-testid="transfer-row" data-status={t.status}>
      <span className="file-icon">
        <FileKindIcon name={t.name} mime={t.mime} />
      </span>
      <span className="file-main">
        <span className="file-name" title={t.name}>
          <span className={`dir-tag ${sending ? 'dir-send' : 'dir-recv'}`}>{sending ? 'Sending' : 'Receiving'}</span>
          {t.name}
        </span>
        <span
          className="progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          aria-label={`${t.name} progress`}
        >
          <span className="progress-fill" style={{ width: `${percent}%` }} />
        </span>
        <span className="file-meta">
          {t.status === 'active' ? (
            <>
              {formatBytes(t.bytes)} of {formatBytes(t.size)}
              {t.rate !== null && ` · ${formatRate(t.rate)}`}
              {t.eta !== null && ` · ${formatDuration(t.eta)} left`}
            </>
          ) : (
            <>
              {STATUS_TEXT[t.status]} · {formatBytes(t.size)}
            </>
          )}
        </span>
      </span>
      <button type="button" className="icon-btn" onClick={onCancel} aria-label={`Cancel ${t.name}`} data-testid="cancel-transfer">
        <XIcon size={16} />
      </button>
    </li>
  );
}

function HistoryRow({ transfer: t }: { transfer: TransferView }) {
  const ok = t.status === 'done';
  return (
    <li className="file-row" data-testid="history-row" data-status={t.status} data-direction={t.direction}>
      <span className={`file-icon ${ok ? 'icon-ok' : 'icon-bad'}`}>{ok ? <CheckIcon size={20} /> : <XIcon size={20} />}</span>
      <span className="file-main">
        <span className="file-name" title={t.name}>
          {t.direction === 'send' ? <UploadIcon size={14} /> : <DownloadIcon size={14} />} {t.name}
        </span>
        <span className="file-meta">
          {STATUS_TEXT[t.status]} · {t.direction === 'send' ? 'sent' : 'received'} · {formatBytes(t.size)} · {fileTypeLabel(t.name, t.mime)}
          {t.verified && (
            <span className="verified">
              {' '}
              · <ShieldIcon size={12} /> SHA-256 verified
            </span>
          )}
        </span>
        {t.error && <span className="row-error">{t.error}</span>}
        {t.note && (
          <span className="row-note" data-testid="transfer-note">
            {t.note}
          </span>
        )}
      </span>
    </li>
  );
}
