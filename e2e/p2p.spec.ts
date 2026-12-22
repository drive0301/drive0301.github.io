import { createHash, randomFillSync } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { createReadStream, mkdirSync, openSync, readFileSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, devices, firefox, expect, test, type Browser, type BrowserType, type Page } from '@playwright/test';

/** Set E2E_BASE_URL to run against a deployed copy, e.g. the live site. */
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4174/';
/** The local test relay started by playwright.config.ts (not used for a deployed site). */
const RELAY_LOG = 'http://127.0.0.1:4180/log';
const LIVE = process.env.E2E_BASE_URL !== undefined;
/** Short-code alphabet: no 0, O, 1, I, L, U or V. */
const SHORT_CODE = /^[2-9A-HJKMNP-TW-Z]{4}-[2-9A-HJKMNP-TW-Z]{4}$/;
const TMP = path.resolve('test-results', 'files');

function makeFile(name: string, bytes: number): string {
  mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, name);
  const fd = openSync(file, 'w');
  const block = Buffer.alloc(Math.min(bytes, 4 * 1024 * 1024) || 1);
  let written = 0;
  while (written < bytes) {
    randomFillSync(block);
    const n = Math.min(block.length, bytes - written);
    writeSync(fd, block, 0, n);
    written += n;
  }
  closeSync(fd);
  return file;
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

interface Peer {
  browser: Browser;
  page: Page;
  errors: string[];
  consoleLog: string[];
}

/**
 * Console messages that came from the app itself. The browser adds its own notes
 * (an unreachable WebSocket or ICE server, Firefox's microtask notice) that no page
 * can switch off; everything else would be the app writing to the console.
 */
const BROWSER_NOTES = [
  /WebSocket connection to '[^']+' failed/,
  /can.t establish a connection to the server at wss?:/,
  /The connection to wss?:\/\/\S+ was interrupted while the page was loading/,
  /The execution of microtasks on this page was reordered/,
  /WebRTC: ICE failed/,
];
function appConsoleOutput(peer: Peer): string[] {
  return peer.consoleLog.filter((line) => !BROWSER_NOTES.some((note) => note.test(line)));
}

/**
 * Each peer is a separate browser process with its own profile.
 *
 * realHostAddresses: browsers hide local IP addresses behind random ".local"
 * names (mDNS). Between Chrome and Firefox on one Windows machine that lookup
 * fails about 1 time in 10 even with plain WebRTC and no app code (measured:
 * 18/20 with mDNS names, 20/20 with real addresses). Real users also have STUN
 * and the relay, so one failed lookup doesn't stop them; these tests switch
 * both off, so Chrome ⇄ Firefox tests use real local addresses. Chrome ⇄ Chrome
 * keeps the ".local" names, so that path stays tested.
 */
async function openPeer(type: BrowserType, url: string = BASE, { realHostAddresses = false } = {}): Promise<Peer> {
  const browser = await type.launch(
    !realHostAddresses
      ? {}
      : type.name() === 'firefox'
        ? { firefoxUserPrefs: { 'media.peerconnection.ice.obfuscate_host_addresses': false } }
        : { args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] },
  );
  const context = await browser.newContext({ acceptDownloads: true });
  // STUN is on by default in the app. The tests switch it off so both browsers
  // connect over this machine only (E2E_STUN=on keeps the default).
  if (process.env.E2E_STUN !== 'on') {
    await context.addInitScript(() => {
      // Once per tab, so a reload (e.g. after "Wipe all") shows what the app itself left behind.
      if (sessionStorage.getItem('e2e-settings') === null) {
        sessionStorage.setItem('e2e-settings', 'set');
        localStorage.setItem('p2p-drive.network-settings.v1', JSON.stringify({ usePublicStun: false, customServerUrl: '' }));
      }
    });
  }
  const page = await context.newPage();
  const errors: string[] = [];
  /** Every console message of any kind: the live site is meant to write nothing at all. */
  const consoleLog: string[] = [];
  page.on('console', (m) => {
    consoleLog.push(`${m.type()}: ${m.text()}`);
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  return { browser, page, errors, consoleLog };
}

async function switchToLongCodes(page: Page) {
  await page.getByTestId('use-long-codes').click();
}

async function connect(a: Page, b: Page): Promise<string> {
  await switchToLongCodes(a);
  await switchToLongCodes(b);
  await a.getByTestId('create-invite').click();
  const invite = await a.getByTestId('invite-code').inputValue({ timeout: 30_000 });
  expect(invite.startsWith('P2PD1.')).toBe(true);
  await expect(a.getByTestId('status-pill')).toContainText('Not connected');

  await b.getByTestId('join-invite').click();
  await b.getByTestId('invite-input').fill(invite);
  await b.getByRole('button', { name: 'Join' }).click();
  const response = await b.getByTestId('response-code').inputValue({ timeout: 30_000 });
  await expect(b.getByTestId('status-pill')).toContainText('Not connected');

  await a.getByTestId('response-input').fill(response);
  await a.getByRole('button', { name: 'Connect' }).click();

  const codeA = (await a.getByTestId('safety-code').textContent({ timeout: 45_000 })) ?? '';
  const codeB = (await b.getByTestId('safety-code').textContent({ timeout: 45_000 })) ?? '';
  expect(codeA).toMatch(/^\d{4} \d{4}$/);
  expect(codeA).toBe(codeB);
  // Before both confirm, nobody may claim a verified connection and sending is locked.
  await expect(a.getByTestId('status-pill')).toContainText('verify safety code');
  return codeA;
}

async function confirmBoth(a: Page, b: Page) {
  await a.getByTestId('confirm-code').click();
  await expect(a.getByTestId('waiting-peer-confirm')).toBeVisible();
  await expect(a.getByTestId('status-pill')).not.toContainText('verified');
  await expect(a.getByTestId('secure-badge')).toHaveCount(0);
  await b.getByTestId('confirm-code').click();
  await expect(a.getByTestId('status-pill')).toHaveText('Connected · verified');
  await expect(b.getByTestId('status-pill')).toHaveText('Connected · verified');
  // The hybrid post-quantum key exchange ran on both sides (the handshake would have failed otherwise).
  for (const page of [a, b]) {
    await expect(page.getByTestId('secure-badge')).toHaveText('End-to-end encrypted · post-quantum');
    await expect(page.getByTestId('inner-encryption')).toContainText('ML-KEM-768');
  }
}

async function sendFiles(from: Page, files: string[]) {
  await from.getByTestId('file-input').setInputFiles(files);
  await from.getByTestId('send-files').click();
}

async function downloadAndHash(page: Page, name: string): Promise<string> {
  const row = page.getByTestId('received-row').filter({ has: page.getByTestId('received-name').getByText(name, { exact: true }) });
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByTestId('download').click()]);
  expect(download.suggestedFilename()).toBe(name);
  const saved = path.join(TMP, `dl-${Date.now()}-${name}`);
  await download.saveAs(saved);
  return sha256File(saved);
}

function pairings(): [string, BrowserType, BrowserType][] {
  return [
    ['chromium ⇄ chromium', chromium, chromium],
    ['chromium ⇄ firefox', chromium, firefox],
  ];
}

for (const [label, typeA, typeB] of pairings()) {
  test.describe(label, () => {
    let a: Peer;
    let b: Peer;

    test.beforeEach(async () => {
      const realHostAddresses = typeA !== typeB;
      a = await openPeer(typeA, BASE, { realHostAddresses });
      b = await openPeer(typeB, BASE, { realHostAddresses });
    });

    test.afterEach(async ({}, info) => {
      if (info.status !== info.expectedStatus) {
        // Print both peers' view to make failures diagnosable.
        for (const [name, peer] of [['A', a], ['B', b]] as const) {
          console.log(`--- peer ${name} ---\n${await peer.page.locator('main').innerText()}\nconsole errors: ${peer.errors.join(' | ')}`);
        }
      }
      await a.browser.close();
      await b.browser.close();
    });

    test('connect, authenticate, transfer several files both ways with verified integrity', async () => {
      await connect(a.page, b.page);

      // Sending is locked until both people confirm the safety code.
      const small = makeFile('notes.txt', 1234);
      await a.page.getByTestId('file-input').setInputFiles([small]);
      await expect(a.page.getByTestId('send-files')).toBeDisabled();
      await confirmBoth(a.page, b.page);
      await expect(a.page.getByTestId('send-files')).toBeEnabled();
      await a.page.getByRole('button', { name: 'Clear', exact: true }).click();

      const files = [makeFile('photo.jpg', 3 * 1024 * 1024 + 17), small, makeFile('empty.dat', 0)];
      await sendFiles(a.page, files);
      await expect(b.page.getByTestId('received-row')).toHaveCount(3, { timeout: 60_000 });
      for (const f of files) {
        expect(await downloadAndHash(b.page, path.basename(f))).toBe(await sha256File(f));
      }
      await expect(a.page.getByTestId('history-row').and(a.page.locator('[data-status="done"]'))).toHaveCount(3);

      // Reverse direction.
      const back = makeFile('reply.bin', 700_000);
      await sendFiles(b.page, [back]);
      await expect(a.page.getByTestId('received-row')).toHaveCount(1, { timeout: 60_000 });
      expect(await downloadAndHash(a.page, 'reply.bin')).toBe(await sha256File(back));

      await expect(a.page.getByTestId('route')).toContainText('Direct');
      expect(a.errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
      for (const p of [a, b]) expect(appConsoleOutput(p)).toEqual([]);
      expect(b.errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
    });

    test('large file transfer is streamed and verified', async () => {
      test.setTimeout(600_000);
      await connect(a.page, b.page);
      await confirmBoth(a.page, b.page);
      const big = makeFile('large.bin', 300 * 1024 * 1024);
      const started = Date.now();
      await sendFiles(a.page, [big]);
      // Progress, speed and remaining time are shown while it runs.
      await expect(a.page.getByTestId('transfer-row').first()).toContainText(/MB\/s|KB\/s/, { timeout: 30_000 });
      await expect(b.page.getByTestId('received-row')).toHaveCount(1, { timeout: 540_000 });
      const seconds = (Date.now() - started) / 1000;
      console.log(`${label}: 300 MiB in ${seconds.toFixed(1)} s (${(300 / seconds).toFixed(1)} MiB/s)`);
      expect(await downloadAndHash(b.page, 'large.bin')).toBe(await sha256File(big));
    });

    test('cancel a transfer from either side', async () => {
      await connect(a.page, b.page);
      await confirmBoth(a.page, b.page);
      const big = makeFile('cancel-me.bin', 200 * 1024 * 1024);

      await sendFiles(a.page, [big]);
      await expect(b.page.getByTestId('transfer-row')).toBeVisible();
      await a.page.getByTestId('cancel-transfer').click();
      await expect(a.page.getByTestId('history-row').first()).toHaveAttribute('data-status', 'cancelled');
      await expect(b.page.getByTestId('history-row').first()).toHaveAttribute('data-status', 'cancelled');
      await expect(b.page.getByTestId('received-row')).toHaveCount(0);

      await sendFiles(a.page, [big]);
      await expect(b.page.getByTestId('transfer-row')).toBeVisible();
      await b.page.getByTestId('cancel-transfer').click();
      await expect(a.page.getByTestId('history-row').first()).toHaveAttribute('data-status', 'cancelled');
      await expect(a.page.getByTestId('history-row').first()).toContainText('Cancelled by the other person');
      // The connection survives cancellation: a new file still goes through.
      const after = makeFile('after-cancel.txt', 999);
      await sendFiles(a.page, [after]);
      await expect(b.page.getByTestId('received-row')).toHaveCount(1);
      expect(await downloadAndHash(b.page, 'after-cancel.txt')).toBe(await sha256File(after));
    });

    test('disconnect, peer is told, and a fresh connection works again', async () => {
      await connect(a.page, b.page);
      await confirmBoth(a.page, b.page);
      await a.page.getByTestId('disconnect').click();
      await expect(a.page.getByTestId('status-pill')).toHaveText('Not connected');
      await expect(b.page.getByTestId('status-pill')).toHaveText('Not connected', { timeout: 30_000 });
      await expect(b.page.getByText('The other person ended the connection.')).toBeVisible();

      await connect(a.page, b.page);
      await confirmBoth(a.page, b.page);
      const f = makeFile('second-session.txt', 4321);
      await sendFiles(b.page, [f]);
      await expect(a.page.getByTestId('received-row')).toHaveCount(1);
    });

    test('a reported safety-code mismatch closes both sides', async () => {
      await connect(a.page, b.page);
      await b.page.getByTestId('reject-code').click();
      await expect(b.page.getByTestId('status-pill')).toHaveText('Not connected');
      await expect(a.page.getByTestId('status-pill')).toHaveText('Not connected', { timeout: 30_000 });
      await expect(a.page.getByText('The other person reported that the safety codes did not match')).toBeVisible();
    });
  });
}

test('invalid, wrong-type and reused signaling codes are rejected with clear messages', async () => {
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  try {
    // Garbage invite
    await switchToLongCodes(a.page);
    await switchToLongCodes(b.page);
    await b.page.getByTestId('join-invite').click();
    await b.page.getByTestId('invite-input').fill('P2PD1.thisisnotvalid');
    await b.page.getByRole('button', { name: 'Join' }).click();
    await expect(b.page.getByRole('alert')).toContainText('That code is not valid');
    await expect(b.page.getByTestId('status-pill')).toHaveText('Not connected');

    // Pasting your own invite as the response
    await a.page.getByTestId('create-invite').click();
    const invite = await a.page.getByTestId('invite-code').inputValue();
    await a.page.getByTestId('response-input').fill(invite);
    await a.page.getByRole('button', { name: 'Connect' }).click();
    await expect(a.page.getByRole('alert')).toContainText('This is an invite code');

    // Tampered code (one character changed) is refused
    const tampered = invite.slice(0, 40) + (invite[40] === 'A' ? 'B' : 'A') + invite.slice(41);
    await a.page.getByTestId('response-input').fill(tampered);
    await a.page.getByRole('button', { name: 'Connect' }).click();
    await expect(a.page.getByRole('alert')).toBeVisible();
    await expect(a.page.getByTestId('status-pill')).toContainText('Not connected');

    // A response from a different invite is refused
    const c = await openPeer(chromium);
    try {
      await switchToLongCodes(c.page);
      await c.page.getByTestId('create-invite').click();
      const otherInvite = await c.page.getByTestId('invite-code').inputValue();
      await b.page.getByTestId('invite-input').fill(otherInvite);
      await b.page.getByRole('button', { name: 'Join' }).click();
      const responseForOther = await b.page.getByTestId('response-code').inputValue();
      await a.page.getByTestId('response-input').fill(responseForOther);
      await a.page.getByRole('button', { name: 'Connect' }).click();
      await expect(a.page.getByRole('alert')).toContainText('belongs to a different invite');
    } finally {
      await c.browser.close();
    }
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

test('the response may be pasted a minute later and still connects', async () => {
  test.setTimeout(240_000);
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  try {
    await switchToLongCodes(a.page);
    await switchToLongCodes(b.page);
    await a.page.getByTestId('create-invite').click();
    const invite = await a.page.getByTestId('invite-code').inputValue();
    await b.page.getByTestId('join-invite').click();
    await b.page.getByTestId('invite-input').fill(invite);
    await b.page.getByRole('button', { name: 'Join' }).click();
    const response = await b.page.getByTestId('response-code').inputValue();
    await a.page.waitForTimeout(70_000);
    await a.page.getByTestId('response-input').fill(response);
    await a.page.getByRole('button', { name: 'Connect' }).click();
    await expect(a.page.getByTestId('safety-code')).toBeVisible({ timeout: 45_000 });
    await expect(b.page.getByTestId('safety-code')).toBeVisible();
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});


// ───────────── short codes (8 characters, through the meeting point) ─────────────

async function createShortCode(a: Page): Promise<string> {
  await a.getByTestId('create-code').click();
  const code = ((await a.getByTestId('short-code').textContent({ timeout: 30_000 })) ?? '').trim();
  expect(code).toMatch(SHORT_CODE);
  return code;
}

async function enterShortCode(b: Page, typed: string) {
  await b.getByTestId('join-code').click();
  await b.getByTestId('short-code-input').fill(typed);
  await b.getByTestId('short-code-connect').click();
}

async function connectShort(a: Page, b: Page): Promise<string> {
  const code = await createShortCode(a);
  if (!LIVE) await expect(a.getByTestId('relay-status')).toHaveText('Meeting points reachable: 1 of 2');
  // People type codes in all sorts of ways.
  await enterShortCode(b, code.toLowerCase().replace('-', ' '));
  const codeA = (await a.getByTestId('safety-code').textContent({ timeout: 60_000 })) ?? '';
  const codeB = (await b.getByTestId('safety-code').textContent({ timeout: 60_000 })) ?? '';
  expect(codeA).toMatch(/^\d{4} \d{4}$/);
  expect(codeA).toBe(codeB);
  await expect(a.getByTestId('short-code')).toHaveCount(0);
  return code;
}

interface RelayLog {
  events: { id: string; pubkey: string; kind: number; tags: string[][]; content: string }[];
  rejected: string[];
}

async function relayLog(): Promise<RelayLog> {
  return (await (await fetch(RELAY_LOG)).json()) as RelayLog;
}

/** Every file stored in this site's private browser storage, as text (to look for plain data). */
async function privateStorageContents(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const out: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle) => {
      for await (const [, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
        if (handle.kind === 'directory') await walk(handle as FileSystemDirectoryHandle);
        else out.push(await (await (handle as FileSystemFileHandle).getFile()).text());
      }
    };
    await walk(await navigator.storage.getDirectory());
    return out;
  });
}

for (const [label, typeA, typeB] of pairings()) {
  test.describe(`short code: ${label}`, () => {
    let a: Peer;
    let b: Peer;

    test.beforeEach(async () => {
      const realHostAddresses = typeA !== typeB;
      a = await openPeer(typeA, BASE, { realHostAddresses });
      b = await openPeer(typeB, BASE, { realHostAddresses });
    });

    test.afterEach(async ({}, info) => {
      if (info.status !== info.expectedStatus) {
        for (const [name, peer] of [['A', a], ['B', b]] as const) {
          console.log(`--- peer ${name} ---\n${await peer.page.locator('main').innerText()}\nconsole errors: ${peer.errors.join(' | ')}`);
        }
      }
      await a.browser.close();
      await b.browser.close();
    });

    test('connect with an 8-character code and transfer both ways; the meeting point sees nothing readable', async () => {
      const before = LIVE ? null : (await relayLog()).events.length;
      await connectShort(a.page, b.page);
      await confirmBoth(a.page, b.page);

      const secret = path.join(TMP, 'secret-notes.txt');
      mkdirSync(TMP, { recursive: true });
      writeFileSync(secret, 'TOP-SECRET-MARKER '.repeat(5000));
      const big = makeFile('short-code-big.bin', 3 * 1024 * 1024 + 17);
      await sendFiles(a.page, [secret, big]);
      await expect(b.page.getByTestId('received-row')).toHaveCount(2, { timeout: 120_000 });
      // Stored encrypted: before any download, the plain text is nowhere in the browser's storage.
      expect((await privateStorageContents(b.page)).some((text) => text.includes('TOP-SECRET-MARKER'))).toBe(false);
      expect(await downloadAndHash(b.page, 'secret-notes.txt')).toBe(await sha256File(secret));
      expect(await downloadAndHash(b.page, 'short-code-big.bin')).toBe(await sha256File(big));

      const back = makeFile('reply.bin', 99_999);
      await sendFiles(b.page, [back]);
      await expect(a.page.getByTestId('received-row')).toHaveCount(1);
      expect(await downloadAndHash(a.page, 'reply.bin')).toBe(await sha256File(back));

      // Files up to 64 MiB are decrypted in memory only, so downloading leaves no plain copy either.
      const stored = await privateStorageContents(b.page);
      expect(stored.some((text) => text.includes('TOP-SECRET-MARKER'))).toBe(false);

      if (!LIVE) {
        const log = await relayLog();
        const ours = log.events.slice(before ?? 0);
        expect(log.rejected).toEqual([]);
        expect(ours.length).toBeGreaterThanOrEqual(3); // join, offer, answer
        for (const e of ours) {
          expect(e.kind).toBe(21059);
          expect(e.content).toMatch(/^[A-Za-z0-9_-]+$/);
          // The content is random-looking ciphertext. Check the decoded bytes for the markers a
          // leaked offer or answer would contain. (Searching the text for short words such as
          // "sdp" was wrong: random base64 letters contain any given 3 letters now and then.)
          const raw = Buffer.from(e.content, 'base64url').toString('latin1');
          for (const marker of ['P2PD1', 'a=candidate', 'a=fingerprint', 'ice-ufrag', 'v=0\r\n', 'webrtc-datachannel', '192.168.', '127.0.0.1']) {
            expect(raw).not.toContain(marker);
            expect(e.content).not.toContain(marker);
          }
          expect(e.tags.map((t) => t[0]).sort()).toEqual(['expiration', 'x']);
        }
        // Every message is signed by a fresh one-time key: nothing links them to a device.
        expect(new Set(ours.map((e) => e.pubkey)).size).toBe(ours.length);
        // All messages are the same size.
        expect(new Set(ours.map((e) => e.content.length)).size).toBe(1);
      }
      expect(a.errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
      expect(b.errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
    });

    test('hide-when-files-are-sent mode keeps transfers working', async () => {
      await connectShort(a.page, b.page);
      await confirmBoth(a.page, b.page);
      await a.page.getByTestId('cover-traffic').check();
      await expect(a.page.getByTestId('cover-active')).toBeVisible();
      await expect(b.page.getByTestId('cover-active')).toContainText('the other person turned it on');
      const f = makeFile('during-cover.bin', 700_000);
      await sendFiles(b.page, [f]);
      await expect(a.page.getByTestId('received-row')).toHaveCount(1, { timeout: 60_000 });
      expect(await downloadAndHash(a.page, 'during-cover.bin')).toBe(await sha256File(f));
      await a.page.getByTestId('cover-traffic').uncheck();
      await expect(b.page.getByTestId('cover-active')).toHaveCount(0);
    });
  });
}

test('short codes: typing mistakes, a wrong code, and cancelling', async () => {
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  try {
    const code = await createShortCode(a.page);
    await b.page.getByTestId('join-code').click();
    await b.page.getByTestId('short-code-input').fill('K7M2-9QX0');
    await b.page.getByTestId('short-code-connect').click();
    await expect(b.page.getByRole('alert')).toContainText('never use 0, O, 1, I, L, U or V');
    await b.page.getByTestId('short-code-input').fill('K7M2-9Q');
    await b.page.getByTestId('short-code-connect').click();
    await expect(b.page.getByRole('alert')).toContainText('exactly 8 characters');

    // A valid-looking but wrong code finds nobody; the person with the real code keeps waiting.
    const alphabet = '23456789ABCDEFGHJKMNPQRSTWXYZ';
    const last = code.at(-1)!;
    const wrong = code.slice(0, -1) + alphabet.charAt((alphabet.indexOf(last) + 1) % alphabet.length);
    await b.page.getByTestId('short-code-input').fill(wrong);
    await b.page.getByTestId('short-code-connect').click();
    await expect(b.page.getByTestId('connection-state')).toContainText('Looking for the other device');
    await b.page.waitForTimeout(6000);
    await expect(b.page.getByTestId('connection-state')).toContainText('Looking for the other device');
    await expect(a.page.getByTestId('short-code')).toHaveText(code);
    await b.page.getByRole('button', { name: 'Cancel' }).click();
    await expect(b.page.getByTestId('status-pill')).toHaveText('Not connected');

    // The right code still works afterwards.
    await enterShortCode(b.page, code);
    await expect(a.page.getByTestId('safety-code')).toBeVisible({ timeout: 60_000 });
    await expect(b.page.getByTestId('safety-code')).toHaveText((await a.page.getByTestId('safety-code').textContent()) ?? '');
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

/** A real JPEG with fake location, camera and comment data added, as phones do. */
async function photoWithHiddenInfo(page: Page): Promise<string> {
  const jpeg = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#3a7';
    g.fillRect(0, 0, 64, 48);
    g.fillStyle = '#fff';
    g.fillRect(10, 10, 20, 20);
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  const body = Buffer.from(jpeg);
  expect(body[0]).toBe(0xff);
  expect(body[1]).toBe(0xd8);
  const segment = (marker: number, payload: Buffer) => {
    const head = Buffer.alloc(4);
    head[0] = 0xff;
    head[1] = marker;
    head.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([head, payload]);
  };
  // EXIF (big-endian TIFF) with one IFD entry: Orientation = 1, then text a phone might hold.
  const tiff = Buffer.concat([
    Buffer.from('MM\0*\0\0\0\x08', 'latin1'),
    Buffer.from([0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from('GPS-SECRET 34.6N 70.2E CameraModel-SECRET', 'latin1'),
  ]);
  const exif = segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
  const comment = segment(0xfe, Buffer.from('Taken at home GPS-SECRET', 'latin1'));
  const file = path.join(TMP, 'holiday.jpg');
  mkdirSync(TMP, { recursive: true });
  writeFileSync(file, Buffer.concat([body.subarray(0, 2), exif, comment, body.subarray(2)]));
  return file;
}

test('hidden photo info (location, camera, comments) is removed before sending', async () => {
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  try {
    await connectShort(a.page, b.page);
    await confirmBoth(a.page, b.page);
    const photo = await photoWithHiddenInfo(a.page);
    expect(readFileSync(photo).includes('GPS-SECRET')).toBe(true);
    await expect(a.page.getByTestId('strip-photo-info')).toBeChecked();
    await sendFiles(a.page, [photo]);
    await expect(b.page.getByTestId('received-row')).toHaveCount(1);
    await expect(a.page.getByTestId('transfer-note')).toContainText('Hidden photo info removed');

    const row = b.page.getByTestId('received-row');
    const [download] = await Promise.all([b.page.waitForEvent('download'), row.getByTestId('download').click()]);
    const saved = path.join(TMP, `dl-${Date.now()}-holiday.jpg`);
    await download.saveAs(saved);
    const received = readFileSync(saved);
    expect(received.includes('GPS-SECRET')).toBe(false);
    expect(received.includes('Taken at home')).toBe(false);
    expect(received.length).toBeLessThan(readFileSync(photo).length);
    // Still a valid picture of the same size.
    const size = await b.page.evaluate(async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
      return [bitmap.width, bitmap.height];
    }, Array.from(received));
    expect(size).toEqual([64, 48]);

    // With the option off, the file is sent exactly as it is.
    await a.page.getByTestId('strip-photo-info').uncheck();
    await sendFiles(a.page, [photo]);
    await expect(b.page.getByTestId('received-row')).toHaveCount(2);
    expect(await downloadAndHashFirst(b.page)).toBe(await sha256File(photo));
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

async function downloadAndHashFirst(page: Page): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('received-row').first().getByTestId('download').click()]);
  const saved = path.join(TMP, `dl-${Date.now()}-first`);
  await download.saveAs(saved);
  return sha256File(saved);
}

test('"Wipe all" disconnects and deletes everything at once', async () => {
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  try {
    await connectShort(a.page, b.page);
    await confirmBoth(a.page, b.page);
    const f = makeFile('to-wipe.bin', 250_000);
    await sendFiles(a.page, [f]);
    await expect(b.page.getByTestId('received-row')).toHaveCount(1);
    expect((await privateStorageContents(b.page)).length).toBeGreaterThan(0);

    await b.page.getByTestId('panic').click();
    await expect(b.page.getByTestId('status-pill')).toHaveText('Not connected');
    await expect(b.page.getByTestId('received-row')).toHaveCount(0);
    await expect(b.page.getByTestId('create-code')).toBeVisible();
    expect(await privateStorageContents(b.page)).toEqual([]);
    expect(await b.page.evaluate(() => localStorage.length)).toBe(0);
    await expect(a.page.getByTestId('status-pill')).toHaveText('Not connected', { timeout: 30_000 });
    await expect(a.page.getByText('The other person ended the connection.')).toBeVisible();
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

test('the offline version works from a file on disk and loads nothing from any website', async () => {
  test.skip(LIVE, 'uses the local test build');
  const offline = pathToFileURL(path.resolve('dist-e2e', 'git-io-offline.html')).href;
  const a = await openPeer(chromium);
  const b = await openPeer(chromium, offline);
  const requests: string[] = [];
  b.page.on('request', (r) => requests.push(r.url()));
  try {
    await b.page.reload();
    await expect(b.page.getByTestId('create-code')).toBeVisible();
    await expect(b.page.getByTestId('offline-download')).toHaveCount(0);
    await connectShort(a.page, b.page);
    await confirmBoth(a.page, b.page);
    const f = makeFile('from-offline.bin', 400_000);
    await sendFiles(b.page, [f]);
    await expect(a.page.getByTestId('received-row')).toHaveCount(1);
    expect(await downloadAndHash(a.page, 'from-offline.bin')).toBe(await sha256File(f));
    const g = makeFile('to-offline.bin', 123_456);
    await sendFiles(a.page, [g]);
    await expect(b.page.getByTestId('received-row')).toHaveCount(1);
    expect(await downloadAndHash(b.page, 'to-offline.bin')).toBe(await sha256File(g));
    // The shared pad works in the offline file too (its strict policy allows only the inlined code).
    await openPad(a.page);
    await openPad(b.page);
    await typeInPad(b.page, 'typed offline');
    await expect.poll(() => padText(a.page)).toBe('typed offline');
    expect(await b.page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="pad-editor"]')!.shadowRoot!.querySelector('.cm-scroller')!).display)).toBe('flex');
    expect(requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
    expect(b.errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

/** The SDP inside a long code (P2PD1. + base64url(deflate-raw(JSON))). */
function sdpOf(code: string): string {
  const json = JSON.parse(inflateRawSync(Buffer.from(code.slice('P2PD1.'.length), 'base64url')).toString('utf8')) as { sdp: string };
  return json.sdp;
}

test('Private route: only the relay address is ever shared, and files go through the relay', async () => {
  test.skip(process.env.E2E_EXPECT_RELAY !== '1', 'needs a build with the real relay (E2E_EXPECT_RELAY=1)');
  const a = await openPeer(chromium);
  const b = await openPeer(process.env.E2E_RELAY_PEER === 'chromium' ? chromium : firefox);
  try {
    for (const peer of [a, b]) {
      await peer.page.getByTestId('private-route-quick').check();
      await expect(peer.page.getByTestId('network-summary')).toContainText('Private route');
    }
    await switchToLongCodes(a.page);
    await switchToLongCodes(b.page);
    await a.page.getByTestId('create-invite').click();
    const invite = await a.page.getByTestId('invite-code').inputValue({ timeout: 30_000 });
    await b.page.getByTestId('join-invite').click();
    await b.page.getByTestId('invite-input').fill(invite);
    await b.page.getByRole('button', { name: 'Join' }).click();
    const response = await b.page.getByTestId('response-code').inputValue({ timeout: 30_000 });
    for (const sdp of [sdpOf(invite), sdpOf(response)]) {
      const candidates = sdp.split(/\r?\n/).filter((l) => l.startsWith('a=candidate'));
      expect(candidates.length).toBeGreaterThan(0);
      // Only relay addresses: no local address, no .local name, no address found via STUN.
      for (const c of candidates) expect(c).toContain(' typ relay ');
    }
    await a.page.getByTestId('response-input').fill(response);
    await a.page.getByRole('button', { name: 'Connect' }).click();
    await expect(a.page.getByTestId('safety-code')).toBeVisible({ timeout: 60_000 });
    await confirmBoth(a.page, b.page);
    await expect(a.page.getByTestId('route')).toContainText('Through the relay', { timeout: 15_000 });
    await expect(b.page.getByTestId('route')).toContainText('Through the relay', { timeout: 15_000 });
    // Large enough that unpaced sending used to stall on the free relay.
    const f = makeFile('via-relay.bin', 8 * 1024 * 1024 + 3);
    const started = Date.now();
    await sendFiles(a.page, [f]);
    if (process.env.E2E_DEBUG === '1') {
      for (let i = 0; i < 40; i++) {
        const row = await a.page.getByTestId('transfer-row').first().innerText().catch(() => '-');
        console.log(`t=${((Date.now() - started) / 1000).toFixed(1)} ${row.replace(/\s+/g, ' ')}`);
        if ((await b.page.getByTestId('received-row').count()) > 0) break;
        await a.page.waitForTimeout(1000);
      }
    }
    await expect(b.page.getByTestId('received-row')).toHaveCount(1, { timeout: 150_000 });
    console.log(`via relay: 8 MiB in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    expect(await downloadAndHash(b.page, 'via-relay.bin')).toBe(await sha256File(f));
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

/** Text of the shared pad as the editor shows it. */
async function padText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const content = document.querySelector('[data-testid="pad-editor"]')?.shadowRoot?.querySelector('.cm-content');
    if (!content) return '';
    return [...content.querySelectorAll('.cm-line')]
      .map((line) => {
        // Leave out the friend's cursor label, which is drawn inside the line.
        const copy = line.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('.cm-friend-caret, .cm-placeholder').forEach((el) => el.remove());
        return copy.textContent.replace(/\u200b/g, '');
      })
      .join('\n');
  });
}

async function openPad(page: Page, status = 'Live') {
  await page.getByTestId('tab-pad').click();
  await expect(page.getByTestId('pad-status')).toContainText(status);
}

async function typeInPad(page: Page, text: string, at: 'end' | 'start' = 'end') {
  await page.locator('[data-testid="pad-editor"] .cm-content').click();
  await page.keyboard.press(at === 'end' ? 'Control+End' : 'Control+Home');
  await page.keyboard.type(text, { delay: 5 });
}

test('shared pad: live typing both ways, merging, language, friend cursor, clear and nothing saved', async () => {
  const a = await openPeer(chromium, BASE, { realHostAddresses: true });
  const b = await openPeer(firefox, BASE, { realHostAddresses: true });
  try {
    // Without a connection the pad works on this device only.
    await openPad(a.page, 'Only on this device');
    await typeInPad(a.page, 'private draft');
    await expect.poll(() => padText(a.page)).toBe('private draft');
    await a.page.getByTestId('tab-files').click();

    await connectShort(a.page, b.page);
    await confirmBoth(a.page, b.page);
    // A new connection starts a new, empty pad: the draft is gone and never reaches B.
    await openPad(a.page);
    await expect.poll(() => padText(a.page)).toBe('');

    // The editor's own styles work under the strict Content Security Policy.
    const scrollerDisplay = await a.page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="pad-editor"]')!.shadowRoot!.querySelector('.cm-scroller')!).display);
    expect(scrollerDisplay).toBe('flex');
    // Spellcheck, autocorrect, Grammarly and translation can't read the text.
    const attrs = await a.page.evaluate(() => {
      const c = document.querySelector('[data-testid="pad-editor"]')!.shadowRoot!.querySelector('.cm-content')!;
      return [c.getAttribute('spellcheck'), c.getAttribute('data-gramm'), c.getAttribute('translate'), c.getAttribute('autocorrect')];
    });
    expect(attrs).toEqual(['false', 'false', 'no', 'off']);

    // A types while B is on the Files tab: B gets a "new changes" dot.
    await typeInPad(a.page, 'hello from A');
    await expect(b.page.getByTestId('tab-pad').getByLabel('new changes')).toBeVisible();
    await openPad(b.page);
    await expect.poll(() => padText(b.page)).toBe('hello from A');
    await expect(b.page.getByTestId('pad-friend')).toBeVisible();
    await expect(b.page.locator('.cm-friend-caret')).toHaveCount(1);
    await expect(b.page.locator('.cm-friend-label')).toHaveText('Friend');

    // B answers on a new line.
    await typeInPad(b.page, '\nreply from B');
    await expect.poll(() => padText(a.page)).toBe('hello from A\nreply from B');

    // Both type at the same moment: both screens end with the same text, nothing lost.
    await Promise.all([typeInPad(a.page, 'AAAA', 'start'), typeInPad(b.page, 'BBBB')]);
    await expect.poll(async () => (await padText(a.page)) === (await padText(b.page)) && (await padText(a.page)).length).toBe(33);
    const merged = await padText(a.page);
    expect(merged.startsWith('AAAA')).toBe(true);
    expect(merged.endsWith('BBBB')).toBe(true);

    // The language is shared and colours code.
    await a.page.getByTestId('pad-language').selectOption('python');
    await expect(b.page.getByTestId('pad-language')).toHaveValue('python');
    await typeInPad(a.page, '\ndef f(x):\n    return x');
    await expect(b.page.locator('.tok-keyword').first()).toBeVisible();

    // Clear for both (two clicks), then Ctrl+Z on the same side brings the text back.
    await a.page.getByTestId('pad-clear').click();
    await a.page.getByTestId('pad-clear').click();
    await expect.poll(() => padText(b.page)).toBe('');
    await a.page.locator('[data-testid="pad-editor"] .cm-content').click();
    await a.page.keyboard.press('Control+z');
    await expect.poll(() => padText(b.page)).toContain('hello from A');

    // Save gives a file with exactly the text.
    const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.getByTestId('pad-save').click()]);
    expect(download.suggestedFilename()).toBe('shared-pad.py');
    const saved = path.join(TMP, `pad-${Date.now()}.py`);
    await download.saveAs(saved);
    expect(readFileSync(saved, 'utf8')).toBe(await padText(a.page));

    // Nothing of the pad is kept in browser storage.
    for (const p of [a.page, b.page]) {
      const stored = await p.evaluate(() =>
        [localStorage, sessionStorage].flatMap((store) => Object.keys(store).map((key) => `${key}=${store.getItem(key) ?? ''}`)).join('\n'),
      );
      expect(stored).not.toContain('hello from A');
      expect(await privateStorageContents(p)).toEqual([]);
    }

    // After the connection ends the text stays, and can still be edited on this device only.
    await a.page.getByTestId('disconnect').click();
    await expect(b.page.getByTestId('pad-status')).toContainText('Only on this device', { timeout: 30_000 });
    expect(await padText(b.page)).toContain('hello from A');
    await typeInPad(b.page, ' (my note)');
    await expect.poll(() => padText(b.page)).toContain('(my note)');
    expect(await padText(a.page)).not.toContain('(my note)');

    // Connecting again wipes both pads and starts a fresh shared one.
    await a.page.getByTestId('tab-files').click();
    await b.page.getByTestId('tab-files').click();
    await connectShort(a.page, b.page);
    await confirmBoth(a.page, b.page);
    await openPad(a.page);
    await openPad(b.page);
    expect(await padText(a.page)).toBe('');
    expect(await padText(b.page)).toBe('');
    await typeInPad(b.page, 'fresh start');
    await expect.poll(() => padText(a.page)).toBe('fresh start');

    for (const p of [a, b]) expect(p.errors.filter((e) => /Content Security Policy|Refused to /.test(e))).toEqual([]);
    for (const p of [a, b]) expect(appConsoleOutput(p)).toEqual([]);
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});

test('shared pad on a phone: touch typing, toolbar and layout fit the screen', async () => {
  const phone = await chromium.launch();
  const phoneContext = await phone.newContext({ ...devices['Pixel 7'], acceptDownloads: true });
  if (process.env.E2E_STUN !== 'on') {
    await phoneContext.addInitScript(() => {
      if (sessionStorage.getItem('e2e-settings') === null) {
        sessionStorage.setItem('e2e-settings', 'set');
        localStorage.setItem('p2p-drive.network-settings.v1', JSON.stringify({ usePublicStun: false, customServerUrl: '' }));
      }
    });
  }
  const m = await phoneContext.newPage();
  await m.goto(BASE);
  const desk = await openPeer(chromium);
  try {
    // Before connecting the phone can type locally. The pad comes first on the pad tab,
    // fully on the first screen, above the connection card.
    await m.getByTestId('tab-pad').tap();
    await expect(m.getByTestId('pad-status')).toContainText('Only on this device');
    await expect(m.locator('.pad-card')).toBeInViewport({ ratio: 0.95 });
    const padTop = (await m.locator('.pad-card').boundingBox())!.y;
    const connectionTop = (await m.locator('.col-side').boundingBox())!.y;
    expect(padTop).toBeLessThan(connectionTop);
    await m.locator('[data-testid="pad-editor"] .cm-content').tap();
    await m.keyboard.type('note on my phone');
    await expect.poll(() => padText(m)).toBe('note on my phone');
    await m.getByTestId('tab-files').tap();

    await connectShort(desk.page, m);
    await confirmBoth(desk.page, m);
    await m.getByTestId('tab-pad').tap();
    await expect(m.getByTestId('pad-status')).toContainText('Live');
    await expect.poll(() => padText(m)).toBe('');
    await openPad(desk.page);
    await m.locator('[data-testid="pad-editor"] .cm-content').tap();
    await m.keyboard.type('typed on the phone');
    await expect.poll(() => padText(desk.page)).toBe('typed on the phone');
    await typeInPad(desk.page, ' + desktop');
    await expect.poll(() => padText(m)).toBe('typed on the phone + desktop');

    // Nothing sticks out of the phone screen.
    const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const box = await m.getByTestId('pad-editor').boundingBox();
    expect(box && box.width).toBeGreaterThan(300);
    expect(box && box.height).toBeGreaterThan(300);
    for (const id of ['pad-language', 'pad-save', 'pad-clear']) await expect(m.getByTestId(id)).toBeInViewport({ ratio: 0.9 });

    // The Files / Shared pad bar stays on screen while scrolling down the page.
    await m.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(m.getByTestId('tab-files')).toBeInViewport();
    await m.getByTestId('tab-files').tap();
    await expect(m.getByTestId('file-input')).toBeAttached();
  } finally {
    await phone.close();
    await desk.browser.close();
  }
});
