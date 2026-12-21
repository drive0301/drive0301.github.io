// Builds the offline version: the whole app as ONE html file that people can
// save and open from their own computer (file://). Nothing is fetched from
// any website when it is opened, so the network never sees the site's name.
//
// Usage: node scripts/make-offline.mjs [buildDir]   (default: dist)
// Output: <buildDir>/git-io-offline.html
//
// The script and style are inlined and the Content Security Policy allows
// exactly those two by their SHA-256 hashes, so no other code can run.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'dist');

// The website splits the shared-pad editor into its own file (loaded when the
// pad is opened). The offline page must be one file, so it gets its own build
// with code splitting off. VITE_* settings (relays, relay switch) carry over.
const work = mkdtempSync(path.join(tmpdir(), 'git-io-offline-'));
const build = path.join(work, 'build');
try {
  execFileSync(process.execPath, [path.resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', build, '--emptyOutDir', '--base', './', '--logLevel', 'warn'], {
    stdio: 'inherit',
    env: { ...process.env, OFFLINE_SINGLE_FILE: '1' },
  });
  makeOffline(build, work);
} finally {
  rmSync(work, { recursive: true, force: true });
}

function makeOffline(build, work) {
  const html = readFileSync(path.join(build, 'index.html'), 'utf8');

  const jsName = html.match(/src="[^"]*?(assets\/[^"/]+\.js)"/)?.[1];
  const cssName = html.match(/href="[^"]*?(assets\/[^"/]+\.css)"/)?.[1];
  if (!jsName || !cssName) throw new Error('Could not find the built script and stylesheet in index.html');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)" \/>/)?.[1];
  if (!csp) throw new Error('index.html has no Content Security Policy');
  const relays = csp.match(/connect-src 'self' ([^;]*)/)?.[1]?.trim();
  if (relays === undefined) throw new Error('Could not read the relay list from the Content Security Policy');

  const favicon = `data:image/svg+xml;base64,${readFileSync(path.join(build, 'favicon.svg')).toString('base64')}`;
  let js = readFileSync(path.join(build, jsName), 'utf8').replaceAll('./favicon.svg', favicon);
  const css = readFileSync(path.join(build, cssName), 'utf8');

  // Inside an inline <script>, the text "<!--", "<script" or "</script" can make
  // the browser end or misread the script. The editor's HTML and Markdown
  // support contains such text inside strings and patterns, where "\x3C" means
  // exactly the same character "<". The result must still parse, and String.raw
  // (where the escape would change the text) must not be used.
  const risky = /<(\/?script|!--)/gi;
  if (risky.test(js)) {
    if (js.includes('String.raw')) throw new Error('Cannot escape the script safely: it uses String.raw');
    js = js.replace(risky, (_, rest) => `\\x3C${rest}`);
    const check = path.join(work, 'check.mjs');
    writeFileSync(check, js);
    execFileSync(process.execPath, ['--check', check], { stdio: 'inherit' });
  }
  for (const [name, text, bad] of [
    ['script', js, /<\/script|<!--|<script/i],
    ['stylesheet', css, /<\/style/i],
  ]) {
    if (bad.test(text)) throw new Error(`The ${name} contains a sequence that cannot be inlined safely`);
  }
  js = js.trimEnd();

  const sha = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
  const policy = [
    "default-src 'none'",
    `script-src ${sha(js)}`,
    `style-src ${sha(css)}`,
    'img-src data: blob:',
    `connect-src ${relays}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');

  let out = html
    .replace(/<meta http-equiv="Content-Security-Policy" content="[^"]+" \/>/, `<meta http-equiv="Content-Security-Policy" content="${policy}" />`)
    .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" type="image/svg+xml" href="${favicon}" />`)
    .replace(/<link rel="manifest"[^>]*>\s*/, '')
    .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
    .replace(/<script type="module"[^>]*><\/script>/, () => `<script type="module">${js}</script>`);
  if (out.includes(jsName) || out.includes(cssName)) throw new Error('A file reference was left in the offline page');

  writeFileSync(path.join(dir, 'git-io-offline.html'), out);
  console.log(`offline version: ${path.join(dir, 'git-io-offline.html')} (${Math.round(out.length / 1024)} KiB)`);
}
