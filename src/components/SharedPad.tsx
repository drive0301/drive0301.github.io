import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder,
  rectangularSelection,
  WidgetType,
} from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { useEffect, useRef, useState } from 'react';
import { ySyncAnnotation, yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { PAD } from '../config';
import { copyThenForget } from '../lib/clipboard';
import { languageExtension } from '../pad/editorLanguages';
import { PAD_LANGUAGES, padExtension, type PadLanguage } from '../pad/languages';
import { usePadView } from '../pad/usePadView';
import padEditorCss from '../styles/pad-editor.css?inline';
import { useSession } from '../session/context';
import { useNow } from './hooks';
import { CheckIcon, CopyIcon, LockIcon, PadIcon, SaveIcon, TrashIcon, WrapIcon } from './Icons';

/** The other person's cursor and selection, drawn inside the editor. */
const setFriend = StateEffect.define<{ anchor: number; head: number } | null>();

class FriendCaret extends WidgetType {
  override toDOM(): HTMLElement {
    const caret = document.createElement('span');
    caret.className = 'cm-friend-caret';
    caret.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'cm-friend-label';
    label.textContent = 'Friend';
    caret.append(label);
    return caret;
  }
  override eq(): boolean {
    return true;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}
const friendCaret = new FriendCaret();
const friendSelection = Decoration.mark({ class: 'cm-friend-selection' });

const friendField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setFriend)) continue;
      const range = effect.value;
      if (!range) {
        next = Decoration.none;
        continue;
      }
      const length = tr.state.doc.length;
      const anchor = Math.min(range.anchor, length);
      const head = Math.min(range.head, length);
      const from = Math.min(anchor, head);
      const to = Math.max(anchor, head);
      const items = [];
      if (from < to) items.push(friendSelection.range(from, to));
      items.push(Decoration.widget({ widget: friendCaret, side: head === from ? -1 : 1 }).range(head));
      next = Decoration.set(items, true);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Stop the browser and common extensions from reading or sending the text:
 * spellcheck (Chrome's enhanced spellcheck and Edge's Editor send text to
 * Google / Microsoft), autocorrect, Chrome's writing suggestions, page
 * translation, Grammarly and LanguageTool.
 */
let editorSheet: CSSStyleSheet | null = null;

/**
 * The editor lives in a shadow root. There, CodeMirror adds its own styles as
 * stylesheets built in code, which the strict Content Security Policy allows
 * (in the page itself it would need <style> tags, which the policy blocks).
 */
function editorRoot(host: HTMLElement): { shadow: ShadowRoot; container: HTMLElement } {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  if (!editorSheet) {
    editorSheet = new CSSStyleSheet();
    editorSheet.replaceSync(padEditorCss);
  }
  if (!shadow.adoptedStyleSheets.includes(editorSheet)) shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, editorSheet];
  shadow.replaceChildren();
  const container = document.createElement('div');
  container.className = 'pad-root';
  shadow.append(container);
  return { shadow, container };
}

const privateInput = [
  EditorView.contentAttributes.of({
    spellcheck: 'false',
    autocorrect: 'off',
    autocapitalize: 'off',
    autocomplete: 'off',
    writingsuggestions: 'false',
    translate: 'no',
    'data-gramm': 'false',
    'data-gramm_editor': 'false',
    'data-enable-grammarly': 'false',
    'data-lt-active': 'false',
    'aria-label': 'Shared pad text',
  }),
  EditorView.editorAttributes.of({ class: 'notranslate', translate: 'no' }),
];

export default function SharedPad() {
  const session = useSession();
  const pad = session.pad;
  const view = usePadView(pad);
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  const languageSlot = useRef(new Compartment());
  const wrapSlot = useRef(new Compartment());
  const editableSlot = useRef(new Compartment());
  const [wrap, setWrap] = useState(true);
  const [position, setPosition] = useState({ line: 1, col: 1 });
  const [friendLine, setFriendLine] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow(1000);

  // Create the editor for this connection's pad.
  useEffect(() => {
    const host = hostRef.current;
    if (!pad || !host) return;
    const live = pad.getView().live;
    const { shadow, container } = editorRoot(host);
    const editor = new EditorView({
      parent: container,
      root: shadow,
      state: EditorState.create({
        doc: pad.text.toJSON(),
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          syntaxHighlighting(classHighlighter),
          bracketMatching(),
          closeBrackets(),
          rectangularSelection(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          EditorView.darkTheme.of(true),
          placeholder('Type here. Only you and your friend can see this. It is never saved.'),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...foldKeymap, ...yUndoManagerKeymap, indentWithTab]),
          yCollab(pad.text, null, { undoManager: pad.undoManager }),
          friendField,
          privateInput,
          languageSlot.current.of(languageExtension(pad.getView().language)),
          wrapSlot.current.of(EditorView.lineWrapping),
          editableSlot.current.of([EditorView.editable.of(live), EditorState.readOnly.of(!live)]),
          // Keep the pad under its size limit (the other side's edits always apply).
          EditorState.transactionFilter.of((tr) => {
            if (!tr.docChanged || tr.annotation(ySyncAnnotation) !== undefined) return tr;
            if (tr.newDoc.length <= PAD.maxChars) return tr;
            setNote(`The pad holds at most ${PAD.maxChars.toLocaleString()} characters.`);
            return [];
          }),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) {
              const main = update.state.selection.main;
              const line = update.state.doc.lineAt(main.head);
              setPosition({ line: line.number, col: main.head - line.from + 1 });
            }
            if (update.selectionSet && update.transactions.some((tr) => tr.annotation(ySyncAnnotation) === undefined)) {
              const main = update.state.selection.main;
              pad.setLocalCursor({ anchor: main.anchor, head: main.head });
            }
          }),
        ],
      }),
    });
    editorRef.current = editor;

    // Draw the friend's cursor after each change (on the next frame, once the editor has the new text).
    let frame = 0;
    const drawFriend = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const range = pad.remoteRange();
        editor.dispatch({ effects: setFriend.of(range) });
        setFriendLine(range ? editor.state.doc.lineAt(Math.min(range.head, editor.state.doc.length)).number : null);
      });
    };
    drawFriend();
    const unsubscribe = pad.subscribe(drawFriend);
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
      editor.destroy();
      editorRef.current = null;
    };
  }, [pad]);

  // Language (shared by both people), read-only after the connection ends.
  useEffect(() => {
    editorRef.current?.dispatch({ effects: languageSlot.current.reconfigure(languageExtension(view.language)) });
  }, [view.language]);
  useEffect(() => {
    editorRef.current?.dispatch({
      effects: editableSlot.current.reconfigure([EditorView.editable.of(view.live), EditorState.readOnly.of(!view.live)]),
    });
  }, [view.live]);
  useEffect(() => {
    editorRef.current?.dispatch({ effects: wrapSlot.current.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(timer);
  }, [note]);
  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmClear]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!pad) {
    return (
      <section className="card pad-card" aria-labelledby="pad-title">
        <header className="card-head">
          <PadIcon />
          <h2 id="pad-title">Shared pad</h2>
        </header>
        <div className="pad-empty">
          <LockIcon size={28} />
          <p className="pad-empty-title">Connect first</p>
          <p className="small muted">
            Then you and your friend can type together here, live. The text goes only between your two devices,
            double-encrypted, and is never saved anywhere.
          </p>
        </div>
      </section>
    );
  }

  const typing = view.live && view.remoteEditAt > 0 && now - view.remoteEditAt < 2500;

  function save() {
    const text = editorRef.current?.state.doc.toString() ?? pad?.text.toJSON() ?? '';
    const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `shared-pad.${padExtension(view.language)}`;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  async function copy() {
    const text = editorRef.current?.state.doc.toString() ?? '';
    if (await copyThenForget(text)) setCopied(true);
    else setNote('Could not copy. Select the text and press Ctrl+C.');
  }

  return (
    <section className="card pad-card" aria-labelledby="pad-title" data-testid="shared-pad">
      <header className="card-head pad-head">
        <PadIcon />
        <h2 id="pad-title">Shared pad</h2>
        {view.live ? (
          <span className="pill pill-ok pad-status" data-testid="pad-status">
            <span className="pill-dot" />
            Live · end-to-end encrypted
          </span>
        ) : (
          <span className="pill pad-status" data-testid="pad-status">
            <span className="pill-dot" />
            Ended · read-only
          </span>
        )}
      </header>

      <div className="pad-toolbar">
        <label className="pad-select">
          <span className="visually-hidden">Language</span>
          <select
            value={view.language}
            disabled={!view.live}
            onChange={(e) => pad.setLanguage(e.target.value as PadLanguage)}
            data-testid="pad-language"
          >
            {PAD_LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={`btn btn-ghost btn-sm${wrap ? ' btn-on' : ''}`}
          aria-pressed={wrap}
          onClick={() => setWrap((w) => !w)}
          title="Wrap long lines"
        >
          <WrapIcon size={16} />
          <span className="hide-sm">Wrap</span>
        </button>
        <span className="pad-toolbar-gap" />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy()} title="Copy all text. It is cleared from the clipboard after one minute.">
          {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
          <span className="hide-sm">{copied ? 'Copied' : 'Copy'}</span>
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={save} title="Save the text as a file on this device" data-testid="pad-save">
          <SaveIcon size={16} />
          <span className="hide-sm">Save</span>
        </button>
        <button
          type="button"
          className={`btn btn-sm ${confirmClear ? 'btn-danger' : 'btn-danger-ghost'}`}
          disabled={!view.live || view.chars === 0}
          onClick={() => {
            if (!confirmClear) {
              setConfirmClear(true);
              return;
            }
            setConfirmClear(false);
            pad.clear();
          }}
          title="Delete all text for both of you (Ctrl+Z brings it back)"
          data-testid="pad-clear"
        >
          <TrashIcon size={16} />
          <span>{confirmClear ? 'Clear for both?' : <span className="hide-sm">Clear</span>}</span>
        </button>
      </div>

      <div className="pad-editor" ref={hostRef} data-testid="pad-editor" />

      <footer className="pad-statusbar small" aria-live="polite">
        <span>
          Ln {position.line}, Col {position.col}
        </span>
        <span>
          {view.chars.toLocaleString()} / {PAD.maxChars.toLocaleString()} characters
        </span>
        {view.live && (
          <span className={`pad-friend${typing ? ' pad-friend-typing' : ''}`} data-testid="pad-friend">
            <span className="pad-friend-dot" />
            {typing ? 'Friend is typing…' : friendLine !== null ? `Friend is on line ${friendLine}` : 'Friend is here'}
          </span>
        )}
        <span className="pad-statusbar-end muted">{note ?? (view.live ? 'Not saved anywhere' : 'Connection ended. Save the text if you need it; a new connection starts an empty pad.')}</span>
      </footer>
    </section>
  );
}
