import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { chromium } = await import(process.env.SNAPCOPY_PLAYWRIGHT || 'playwright');
const root = fileURLToPath(new URL('../docs/', import.meta.url));
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const prefix = '/SnapCopy/';
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const file = path.resolve(root, pathname.slice(prefix.length) || 'index.html');
  if (!pathname.startsWith(prefix) || !file.startsWith(root)) {
    response.writeHead(404).end();
    return;
  }
  try {
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] });
    response.end(await readFile(file));
  } catch {
    response.destroy();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/SnapCopy/`;
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.SNAPCOPY_CHROMIUM || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, permissions: ['camera', 'clipboard-read', 'clipboard-write'], hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.snapCheck = { urls: 0, streams: [] };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (...args) => { window.snapCheck.urls++; return create(...args); };
    URL.revokeObjectURL = (...args) => { window.snapCheck.urls--; return revoke(...args); };
    const getCamera = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (...args) => {
      const stream = await getCamera(...args);
      window.snapCheck.streams.push(stream);
      return stream;
    };
  });
  const ready = selector => page.waitForFunction(id => !document.querySelector(id).disabled, selector);
  const count = expected => page.waitForFunction(n => document.querySelector('#history-count').textContent === n + ' / 5', expected);
  const cameraMode = expected => page.waitForFunction(value => document.querySelector('#finder').dataset.source === value, expected);
  const size = () => page.locator('#image-size').textContent();
  const clipboard = () => page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    return Promise.all(items.map(async item => {
      const blob = await item.getType('image/png');
      const bitmap = await createImageBitmap(blob);
      const result = [blob.type, bitmap.width, bitmap.height];
      bitmap.close();
      return result;
    }));
  });
  await page.goto(url);
  if (process.env.SNAPCOPY_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SNAPCOPY_SCREENSHOTS, 'snapcopy-desktop.png') });
  await page.locator('#start-camera').click();
  await cameraMode('live');
  assert.ok(await page.locator('#camera').evaluate(video => video.videoWidth > 0));
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await cameraMode('off');
  assert.ok(await page.evaluate(() => snapCheck.streams[0].getTracks().every(track => track.readyState === 'ended')));
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await cameraMode('live');
  await page.locator('#shutter').click();
  await count(1);
  await ready('#copy-photo');
  assert.ok(await page.evaluate(() => snapCheck.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))));
  await page.locator('#delete-photo').click();
  await count(0);
  await cameraMode('live');
  assert.equal(await page.evaluate(() => snapCheck.urls), 0);
  await page.locator('#camera-stop').click();
  await cameraMode('off');
  console.log('PASS real browser media API with a virtual camera, frame capture, background suspend and resume, photo disposal');

  await page.locator('#sample-start').click();
  await cameraMode('sample');
  await page.locator('#shutter').click();
  await count(1);
  await ready('#copy-photo');
  assert.equal(await size(), '1536 × 864 px');
  await page.locator('[data-ratio="1"]').click();
  assert.equal(await size(), '864 × 864 px');
  await page.locator('#undo').click();
  assert.equal(await size(), '1536 × 864 px');
  await page.locator('#rotate').click();
  assert.equal(await size(), '864 × 1536 px');
  await page.locator('#copy-photo').click();
  await page.getByText('PNG画像をコピーしました', { exact: true }).waitFor();
  assert.deepEqual(await clipboard(), [['image/png', 864, 1536]]);
  assert.equal(await page.locator('.thumb-check').count(), 1);
  await page.locator('#reset').click();
  assert.equal(await size(), '1536 × 864 px');
  const corner = await page.locator('[data-handle="se"]').boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x - 60, corner.y - 40, { steps: 8 });
  await page.mouse.up();
  assert.notEqual(await size(), '1536 × 864 px');
  const edge = await page.locator('[data-handle="e"]').boundingBox();
  const afterCorner = await size();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x - 28, edge.y + edge.height / 2, { steps: 6 });
  await page.mouse.up();
  assert.notEqual(await size(), afterCorner);
  await page.locator('#undo').click();
  assert.equal(await size(), afterCorner);
  await ready('#copy-photo');
  await page.locator('#copy-photo').click();
  await page.getByText('PNG画像をコピーしました', { exact: true }).waitFor();
  const cropSize = afterCorner.match(/\d+/g).map(Number);
  assert.deepEqual(await clipboard(), [['image/png', ...cropSize]]);

  const touch = await context.newCDPSession(page);
  const stage = await page.locator('#editor-stage').boundingBox();
  const middleX = Math.round(stage.x + stage.width / 2);
  const middleY = Math.round(stage.y + stage.height / 2);
  const fingers = distance => [{ x: middleX - distance, y: middleY, id: 1 }, { x: middleX + distance, y: middleY, id: 2 }];
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(36) });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(82) });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.ok(Number((await size()).match(/\d+/)[0]) < cropSize[0]);
  await page.locator('#undo').click();
  assert.equal(await size(), afterCorner);

  console.log('PASS crop ratios, corner and edge dragging, rotation, undo, reset, PNG content and dimensions');

  await page.locator('#editor-back').click();
  await page.locator('[data-mode="burst"]').click();
  for (let i = 2; i <= 5; i++) {
    await page.locator('#shutter').click();
    await count(i);
  }
  assert.ok(await page.locator('#editor-panel').isHidden());
  const firstThumb = page.locator('[data-photo]').first();
  const lastThumb = page.locator('[data-photo]').last();
  const [firstId, oldestId, firstBox, lastBox] = await Promise.all([firstThumb.getAttribute('data-photo'), lastThumb.getAttribute('data-photo'), firstThumb.boundingBox(), lastThumb.boundingBox()]);
  await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + firstBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2, { steps: 10 });
  await page.mouse.up();
  assert.equal(await lastThumb.getAttribute('data-photo'), firstId);
  await page.locator('#shutter').click();
  await page.waitForFunction(id => !document.querySelector('[data-photo="' + id + '"]'), oldestId);
  await count(5);
  assert.equal(await page.evaluate(() => snapCheck.urls), 10);
  console.log('PASS continuous capture, 5-photo cap, drag ordering, age-based eviction and Object URL release');

  await page.locator('#multi-toggle').click();
  await page.locator('[data-photo]').nth(0).click();
  await page.locator('[data-photo]').nth(1).click();
  await page.locator('#combine-open').click();
  for (const [layout, dimensions] of [['vertical', [1536, 1728]], ['horizontal', [3072, 864]], ['grid', [3072, 864]]]) {
    await page.locator(`[data-layout="${layout}"]`).click();
    await ready('#copy-combined');
    await page.locator('#copy-combined').click();
    await page.locator('#combine .dialog-toast').getByText('PNG画像をコピーしました', { exact: true }).waitFor();
    assert.deepEqual(await clipboard(), [['image/png', ...dimensions]]);
  }
  await page.locator('#copy-separate').click();
  await page.getByRole('button', { name: '個別画像をコピー' }).click();
  await page.waitForFunction(() => /環境で複数|許可されません|貼り付け先で枚数/.test(document.querySelector('#combine .dialog-toast')?.textContent || ''));
  const independentReport = await page.locator('#combine .dialog-toast').textContent();
  const items = independentReport.includes('枚数を確認') ? await clipboard() : [];
  console.log('PASS vertical, horizontal and grid composition, previews and clipboard. Independent items:', items.length, independentReport);
  await page.locator('#combine [data-close]').click();
  await page.waitForFunction(() => snapCheck.urls === 10);
  await page.locator('#multi-toggle').click();
  await page.locator('#auto-toggle').click();
  await page.locator('#shutter').click();
  await page.getByText('PNG画像を自動コピーしました', { exact: true }).waitFor();
  assert.deepEqual(await clipboard(), [['image/png', 1536, 864]]);
  await page.locator('#delete-all').click();
  await count(0);
  assert.equal(await page.evaluate(() => snapCheck.urls), 0);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.reload();
  await page.locator('#sample-start').click();
  await cameraMode('sample');
  await page.locator('#shutter').click();
  await count(1);
  await page.reload();
  await count(0);
  const caches = await page.evaluate(async () => {
    const keys = await window.caches.keys();
    const requests = await Promise.all(keys.map(async name => (await (await window.caches.open(name)).keys()).map(req => req.url)));
    return requests.flat();
  });
  assert.equal(caches.length, 13);
  assert.ok(caches.every(key => key.startsWith(url) && !key.startsWith('blob:')));
  assert.deepEqual(errors, []);
  console.log('PASS automatic clipboard, delete all, offline reload and capture, empty volatile history after reload, app-only cache');

  for (const [width, height] of [[390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.locator('#shutter').isVisible());
    if (process.env.SNAPCOPY_SCREENSHOTS && width < height) await page.screenshot({ path: path.join(process.env.SNAPCOPY_SCREENSHOTS, 'snapcopy-mobile.png') });
  }
  console.log('PASS mobile portrait and landscape layout without horizontal overflow');

  const unsupported = await browser.newContext();
  const fallbackPage = await unsupported.newPage();
  await fallbackPage.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await fallbackPage.goto(url);
  await fallbackPage.locator('#sample-start').click();
  await fallbackPage.locator('#shutter').click();
  await fallbackPage.getByRole('button', { name: '長押しでコピー' }).click();
  assert.ok(await fallbackPage.locator('#manual-copy').isVisible());
  assert.ok((await fallbackPage.locator('#manual-image').getAttribute('src')).startsWith('blob:'));
  await fallbackPage.locator('#manual-copy [data-close]').click();
  await fallbackPage.waitForFunction(() => !document.querySelector('#manual-image').hasAttribute('src'));
  console.log('PASS image-copy fallback and URL cleanup when Clipboard API is missing');
} finally {
  await browser?.close();
  server.close();
}
