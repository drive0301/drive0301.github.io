import { CLIPBOARD_FORGET_MS } from '../config';

let pending: { text: string; timer: ReturnType<typeof setTimeout> } | null = null;

/**
 * Copy a code, then wipe it from the clipboard after a short time (and when
 * the connection opens or the panic button is pressed), so it can't be pasted
 * later by someone else. Browsers only allow clipboard writes while the page
 * has focus, so the wipe is best effort. Windows clipboard history (Win+V),
 * if the person turned it on, keeps its own copy that a web page can't clear.
 */
export async function copyThenForget(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return false;
  }
  if (pending) clearTimeout(pending.timer);
  pending = { text, timer: setTimeout(() => void forgetCopiedCode(), CLIPBOARD_FORGET_MS) };
  return true;
}

/** Clear the clipboard if it may still hold a code this page copied. */
export async function forgetCopiedCode(): Promise<void> {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending = null;
  try {
    await navigator.clipboard.writeText('');
  } catch {
    /* page not focused; nothing more a web page can do */
  }
}
