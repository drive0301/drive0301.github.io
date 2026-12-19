// Builds the offline version: the whole app as ONE html file that people can
// save and open from their own computer (file://). Nothing is fetched from
// any website when it is opened, so the network never sees the site's name.
//
// Usage: node scripts/make-offline.mjs [buildDir]   (default: dist)
// Output: <buildDir>/p2p-drive-offline.html
//
// The script and style are inlined and the Content Security Policy allows
// exactly those two by their SHA-256 hashes, so no other code can run.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'dist');
const html = readFileSync(path.join(dir, 'index.html'), 'utf8');

const jsName = html.match(/src="[^"]*?(assets\/[^"/]+\.js)"/)?.[1];
const cssName = html.match(/href="[^"]*?(assets\/[^"/]+\.css)"/)?.[1];
if (!jsName || !cssName) throw new Error('Could not find the built script and stylesheet in index.html');
const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)" \/>/)?.[1];
if (!csp) throw new Error('index.html has no Content Security Policy');
const relays = csp.match(/connect-src 'self' ([^;]*)/)?.[1]?.trim();
if (relays === undefined) throw new Error('Could not read the relay list from the Content Security Policy');

const favicon = `data:image/svg+xml;base64,${readFileSync(path.join(dir, 'favicon.svg')).toString('base64')}`;
let js = readFileSync(path.join(dir, jsName), 'utf8').replaceAll('./favicon.svg', favicon);
const css = readFileSync(path.join(dir, cssName), 'utf8');
for (const [name, text, bad] of [
  ['script', js, /<\/script|<!--/i],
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

writeFileSync(path.join(dir, 'p2p-drive-offline.html'), out);
console.log(`offline version: ${path.join(dir, 'p2p-drive-offline.html')} (${Math.round(out.length / 1024)} KiB)`);
