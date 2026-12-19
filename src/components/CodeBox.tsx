import { useId, useRef, useState } from 'react';
import { copyThenForget } from '../lib/clipboard';
import { CheckIcon, CopyIcon } from './Icons';

/** Read-only box showing a signaling code, with a copy button. */
export function CodeBox({ label, code, testId }: { label: string; code: string; testId: string }) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  async function copy() {
    if (await copyThenForget(code)) {
      setCopied('yes');
    } else {
      // Clipboard permission denied: select the text so the person can copy it manually.
      ref.current?.select();
      setCopied('failed');
    }
    setTimeout(() => setCopied(null), 2500);
  }

  return (
    <div className="codebox">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        ref={ref}
        className="code-text"
        readOnly
        value={code}
        rows={4}
        spellCheck={false}
        data-testid={testId}
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="codebox-actions">
        <button type="button" className="btn btn-primary" onClick={() => void copy()}>
          {copied === 'yes' ? <CheckIcon /> : <CopyIcon />}
          {copied === 'yes' ? 'Copied' : 'Copy code'}
        </button>
        <span className="muted small" aria-live="polite">
          {copied === 'failed' ? 'Copy was blocked. The code is selected: press Ctrl+C (⌘C on Mac).' : `${code.length.toLocaleString()} characters`}
        </span>
      </div>
    </div>
  );
}

/** Text area for pasting a code, with a submit button and an inline error. */
export function PasteBox({
  label,
  placeholder,
  buttonLabel,
  busy,
  error,
  onSubmit,
  testId,
}: {
  label: string;
  placeholder: string;
  buttonLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (code: string) => void;
  testId: string;
}) {
  const [value, setValue] = useState('');
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <form
      className="codebox"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value);
      }}
    >
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="code-text"
        value={value}
        rows={4}
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        data-testid={testId}
        onChange={(e) => setValue(e.target.value)}
      />
      {error && (
        <p className="inline-error" id={errorId} role="alert">
          {error}
        </p>
      )}
      <div className="codebox-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || value.trim().length === 0}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {buttonLabel}
        </button>
      </div>
    </form>
  );
}
