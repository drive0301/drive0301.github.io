import { createHash, randomFillSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, firefox, test, type Browser, type BrowserType, type Page } from '@playwright/test';

/** Short-code flow against the real rendezvous server (see playwright.config.ts). */
const BASE = 'http://127.0.0.1:4175/';
const SERVER = 'http://127.0.0.1:8787';
const TMP = path.resolve('test-results', 'files');

interface Peer {
  browser: Browser;
  page: Page;
}

async function openPeer(type: BrowserType): Promise<Peer> {
  const browser = await type.launch();
  const page = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await page.goto(BASE);
  return { browser, page };
}

async function createShortCode(page: Page): Promise<string> {
  await page.getByTestId('create-invite').click();
  const code = (await page.getByTestId('short-code').textContent({ timeout: 30_000 })) ?? '';
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  return code;
}

async function joinWith(page: Page, typed: string) {
  await page.getByTestId('join-invite').click();
  await page.getByTestId('invite-input').fill(typed);
  await page.getByRole('button', { name: 'Join' }).click();
}

const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

for (const [label, typeB] of [
  ['chromium ⇄ chromium', chromium],
  ['chromium ⇄ firefox', firefox],
] as const) {
  test(`${label}: connect by typing a short code, verify, transfer`, async () => {
    const a = await openPeer(chromium);
    const b = await openPeer(typeB);
    try {
      const code = await createShortCode(a.page);
      // Typed the way a person might after hearing it: lower case, spaces instead of the dash.
      await joinWith(b.page, code.toLowerCase().replace('-', ' '));

      const codeA = await a.page.getByTestId('safety-code').textContent({ timeout: 60_000 });
      const codeB = await b.page.getByTestId('safety-code').textContent({ timeout: 60_000 });
      expect(codeA).toBe(codeB);
      await a.page.getByTestId('confirm-code').click();
      await b.page.getByTestId('confirm-code').click();
      await expect(a.page.getByTestId('status-pill')).toHaveText('Connected · verified');

      mkdirSync(TMP, { recursive: true });
      const file = path.join(TMP, `short-${typeB.name()}.bin`);
      writeFileSync(file, randomFillSync(Buffer.alloc(2_500_000)));
      await a.page.getByTestId('file-input').setInputFiles([file]);
      await a.page.getByTestId('send-files').click();
      await expect(b.page.getByTestId('received-row')).toHaveCount(1, { timeout: 60_000 });
      const [download] = await Promise.all([b.page.waitForEvent('download'), b.page.getByTestId('download').click()]);
      const saved = path.join(TMP, `short-dl-${typeB.name()}.bin`);
      await download.saveAs(saved);
      expect(sha(saved)).toBe(sha(file));
    } finally {
      await a.browser.close();
      await b.browser.close();
    }
  });
}

test('a short code works only once, and wrong codes are refused', async () => {
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  const c = await openPeer(chromium);
  try {
    await joinWith(c.page, 'ZZZZ-ZZZZ');
    await expect(c.page.getByRole('alert')).toContainText('No invite was found for this code', { timeout: 30_000 });

    const code = await createShortCode(a.page);
    await joinWith(b.page, code);
    await expect(b.page.getByTestId('safety-code')).toBeVisible({ timeout: 60_000 });

    // Same code again from a third device: refused, and the first connection is unaffected.
    await c.page.getByTestId('invite-input').fill(code);
    await c.page.getByRole('button', { name: 'Join' }).click();
    await expect(c.page.getByRole('alert')).toContainText(/already been used|No invite was found/, { timeout: 30_000 });
    await expect(a.page.getByTestId('safety-code')).toBeVisible();
  } finally {
    await a.browser.close();
    await b.browser.close();
    await c.browser.close();
  }
});

test('if the short-code server cannot be reached, the long code still works', async () => {
  const a = await openPeer(chromium);
  const b = await openPeer(chromium);
  try {
    await a.page.route(`${SERVER}/**`, (route) => route.abort());
    await a.page.getByTestId('create-invite').click();
    await expect(a.page.getByText('could not be reached')).toBeVisible({ timeout: 30_000 });
    const invite = await a.page.getByTestId('invite-code').inputValue();
    await joinWith(b.page, invite);
    const response = await b.page.getByTestId('response-code').inputValue({ timeout: 30_000 });
    await a.page.getByTestId('response-input').fill(response);
    await a.page.getByRole('button', { name: 'Connect' }).click();
    await expect(a.page.getByTestId('safety-code')).toBeVisible({ timeout: 60_000 });
  } finally {
    await a.browser.close();
    await b.browser.close();
  }
});
