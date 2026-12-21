import { cpp } from '@codemirror/lang-cpp';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { html } from '@codemirror/lang-html';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { php } from '@codemirror/lang-php';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import type { Extension } from '@codemirror/state';
import type { PadLanguage } from './languages';

/** CodeMirror language support for each pad language. */
export function languageExtension(language: PadLanguage): Extension {
  switch (language) {
    case 'markdown':
      return markdown();
    case 'javascript':
      return javascript({ jsx: true });
    case 'typescript':
      return javascript({ jsx: true, typescript: true });
    case 'python':
      return python();
    case 'html':
      return html();
    case 'css':
      return css();
    case 'json':
      return json();
    case 'sql':
      return sql();
    case 'java':
      return java();
    case 'cpp':
      return cpp();
    case 'php':
      return php();
    case 'xml':
      return xml();
    case 'rust':
      return rust();
    case 'go':
      return go();
    case 'plain':
      return [];
  }
}
