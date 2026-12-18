import { formatSafetyCode } from '../auth/safetyCode';
import type { AuthState } from '../auth/authenticator';
import { CheckIcon, ShieldIcon, XIcon } from './Icons';

export function SafetyCheck({ auth, onConfirm, onReject }: { auth: AuthState | null; onConfirm: () => void; onReject: () => void }) {
  if (!auth || auth.phase === 'exchanging') {
    return (
      <div className="step-block" aria-live="polite">
        <p className="status-line">
          <span className="spinner" aria-hidden="true" /> Encrypted channel open. Running the security check…
        </p>
      </div>
    );
  }
  if (auth.phase !== 'compare') return null;

  return (
    <div className="safety" aria-live="polite">
      <div className="safety-head">
        <ShieldIcon size={20} />
        <h3>Check the safety code</h3>
      </div>
      <p className="safety-code" data-testid="safety-code" aria-label={`Safety code ${auth.safetyCode.split('').join(' ')}`}>
        {formatSafetyCode(auth.safetyCode)}
      </p>
      <p className="small">
        Read this code to the other person on a phone call, or show it in person. Their screen must show the{' '}
        <strong>same 8 digits</strong>. Don’t compare it in the same chat you used to send the codes: if that chat was tampered with, the
        comparison could be too.
      </p>
      {auth.localConfirmed ? (
        <p className="status-line" data-testid="waiting-peer-confirm">
          <span className="spinner" aria-hidden="true" /> You confirmed. Waiting for the other person to confirm…
        </p>
      ) : (
        <div className="button-row">
          <button type="button" className="btn btn-primary" onClick={onConfirm} data-testid="confirm-code">
            <CheckIcon /> Codes match
          </button>
          <button type="button" className="btn btn-danger-ghost" onClick={onReject} data-testid="reject-code">
            <XIcon /> They don’t match
          </button>
        </div>
      )}
      {auth.remoteConfirmed && !auth.localConfirmed && <p className="small muted">The other person has already confirmed.</p>}
    </div>
  );
}
