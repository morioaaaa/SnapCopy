import assert from 'node:assert/strict';
import { serveFixture } from './fixture.mjs';

const { webkit, devices } = await import(process.env.SNAPCOPY_PLAYWRIGHT || 'playwright');
const { server, url } = await serveFixture();
let browser;
try {
  browser = await webkit.launch({ executablePath: process.env.SNAPCOPY_WEBKIT || undefined });
  const context = await browser.newContext({ ...devices['iPhone 15'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    if (!navigator.clipboard?.write) return;
    const realWrite = navigator.clipboard.write.bind(navigator.clipboard);
    navigator.clipboard.write = items => {
      const write = realWrite(items);
      void write.then(async () => {
        const blob = await items[0].getType('image/png');
        const bitmap = await createImageBitmap(blob);
        window.snapWrite = [items.length, blob.type, bitmap.width, bitmap.height];
        bitmap.close();
      }).catch(() => {});
      return write;
    };
  });
  await page.goto(url);
  await page.locator('#sample-start').click();
  await page.locator('#shutter').click();
  await page.locator('[data-ratio="1"]').click();
  await page.locator('#rotate').click();
  await page.getByRole('button', { name: '画像をコピー' }).click();
  await page.getByText('PNG画像をコピーしました', { exact: true }).waitFor();
  await page.waitForFunction(() => window.snapWrite);
  assert.deepEqual(await page.evaluate(() => snapWrite), [1, 'image/png', 864, 864]);
  await page.locator('#editor-back').click();
  await page.locator('#settings-open').click();
  await page.locator('#auto-toggle').click();
  await page.locator('#settings-close').click();
  await page.locator('#shutter').click();
  await page.getByText('PNG画像を自動コピーしました', { exact: true }).waitFor();
  await page.waitForFunction(() => window.snapWrite?.[2] === 1536);
  assert.deepEqual(await page.evaluate(() => snapWrite), [1, 'image/png', 1536, 864]);
  await page.locator('#multi-toggle').click();
  await page.locator('[data-photo]').nth(1).click();
  await page.locator('#combine-open').click();
  await page.getByRole('button', { name: '個別コピーを試す' }).click();
  await page.getByRole('button', { name: '個別画像をコピー' }).click();
  await page.waitForFunction(() => /環境で複数|許可されません|貼り付け先で枚数/.test(document.querySelector('#combine .dialog-toast')?.textContent || ''));
  const independentReport = await page.locator('#combine .dialog-toast').textContent();
  console.log('WebKit independent items:', independentReport);
  await page.locator('#combine [data-close]').click();

  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await page.goto(url + '?offline', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#history-count').textContent === '0 / 5');
  await page.locator('#sample-start').click();
  await page.locator('#shutter').click();
  await page.waitForFunction(() => document.querySelector('#history-count').textContent === '1 / 5');
  assert.deepEqual(errors, []);
  console.log('PASS Linux WebKit with iPhone 15 viewport: crop, rotation, user-activated PNG write, auto-copy, and offline reload');
} finally {
  await browser?.close();
  server.close();
}
