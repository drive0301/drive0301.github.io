/** Languages the shared pad can colour. Shared between both people through the pad itself. */
export const PAD_LANGUAGES = [
  { id: 'plain', label: 'Plain text', ext: 'txt' },
  { id: 'markdown', label: 'Markdown', ext: 'md' },
  { id: 'javascript', label: 'JavaScript', ext: 'js' },
  { id: 'typescript', label: 'TypeScript', ext: 'ts' },
  { id: 'python', label: 'Python', ext: 'py' },
  { id: 'html', label: 'HTML', ext: 'html' },
  { id: 'css', label: 'CSS', ext: 'css' },
  { id: 'json', label: 'JSON', ext: 'json' },
  { id: 'sql', label: 'SQL', ext: 'sql' },
  { id: 'java', label: 'Java', ext: 'java' },
  { id: 'cpp', label: 'C / C++', ext: 'cpp' },
  { id: 'php', label: 'PHP', ext: 'php' },
  { id: 'xml', label: 'XML', ext: 'xml' },
  { id: 'rust', label: 'Rust', ext: 'rs' },
  { id: 'go', label: 'Go', ext: 'go' },
] as const;

export type PadLanguage = (typeof PAD_LANGUAGES)[number]['id'];

const IDS: ReadonlySet<string> = new Set(PAD_LANGUAGES.map((l) => l.id));

export function isPadLanguage(value: unknown): value is PadLanguage {
  return typeof value === 'string' && IDS.has(value);
}

export function padExtension(language: PadLanguage): string {
  return PAD_LANGUAGES.find((l) => l.id === language)?.ext ?? 'txt';
}
