import { createHash, randomFillSync } from 'node:crypto';
import { createReadStream, mkdirSync, openSync, writeSync, closeSync } from 'node:fs';
import path from 'node:path';
import { chromium, firefox, expect, test, type Browser, type BrowserType, type Page } from '@playwright/test';

/** Set E2E_BASE_URL to run against a deployed copy, e.g. the live site. */
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4174/';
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
}

/** Each peer is a separate browser process with its own profile. */
async function openPeer(type: BrowserType): Promise<Peer> {
  const browser = await type.launch();
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  return { browser, page, errors };
}

async function connect(a: Page, b: Page): Promise<string> {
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
  await b.getByTestId('confirm-code').click();
  await expect(a.getByTestId('status-pill')).toHaveText('Connected · verified');
  await expect(b.getByTestId('status-pill')).toHaveText('Connected · verified');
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
      a = await openPeer(typeA);
      b = await openPeer(typeB);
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

