// The app in WebKit, the engine of Safari (not part of npm test; needs a one-time download of about 60 MB):
//   npx playwright-core install webkit
//   node test/webkit.mjs
// The camera is simulated and WebKit for Windows and Linux has no MediaStream, MediaRecorder, WebCodecs or
// OffscreenCanvas, so this covers the paths of older iPhones (iOS 16 and before), not recording and not the photo
// engine's worker. It does cover what differs most from Chrome: storage of captures, offline start, styles, WebGL.
import path from 'node:path';
import { webkit } from 'playwright-core';
import { startServer, stopServer, BASE, MOCK, TEST, OUT } from './lib.mjs';
import { count, waitCount, waitIdle, records, samples, setMode, shutter, ctl, ready, color, MARK, check, summary } from './h.mjs';

await startServer();
const browser = await webkit.launch({ headless: true });
const NOISE = /favicon/;
async function open(ctx, wait = true) {
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !NOISE.test(m.text())) page.errors.push('[' + m.type() + '] ' + m.text());
    if (process.env.VERBOSE) console.log('   ', m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => page.errors.push('[pageerror] ' + e.message));
  await page.goto(BASE + '/app/index.html');
  if (wait) await ready(page);
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, 'webkit-' + name + '.png') });

try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await ctx.addInitScript({ path: path.join(TEST, 'webkit-shim.js') });
  await ctx.addInitScript({ path: MOCK });
  let page = await open(ctx);
  console.log('W1 photo and storage');
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  let recs = await records(page);
  check('photo saved at the size of the camera frame', recs[0].w === 960 && recs[0].h === 1280 && recs[0].size > 20000, JSON.stringify(recs[0]));
  let s = await samples(page, recs[0].id, [MARK.red, MARK.green, MARK.white]);
  check('picture content is right', color.isRed(s.px[0]) && color.isGreen(s.px[1]) && color.isWhite(s.px[2]), JSON.stringify(s.px));
  await shot(page, 'photo');
  await ctl(page, 'filter').tap(); await page.locator('.chip', { hasText: 'Mono' }).tap();
  await page.locator('#finder').tap({ position: { x: 30, y: 30 } });
  await shutter(page); await waitCount(page, 2); await waitIdle(page);
  recs = await records(page);
  s = await samples(page, recs[0].id, [[0.5, 0.5], [0.2, 0.9]]);
  check('filter applied', s.px.every(([r, g, b]) => Math.abs(r - g) < 5 && Math.abs(g - b) < 5), JSON.stringify(s.px));
  await page.close();
  page = await open(ctx);
  check('captures are read back from WebKit\'s database after a relaunch', (await count(page)) === 2, 'count ' + (await count(page)));
  recs = await records(page);
  check('and still decode', (await samples(page, recs[1].id, [MARK.red])).px.every(color.isRed));

  console.log('W2 gallery, viewer, settings');
  await page.locator('#gal').tap();
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile img').length === 2, null, { timeout: 8000 });
  await page.waitForTimeout(500);
  await shot(page, 'gallery');
  await page.locator('#galgrid .tile').first().tap();
  await page.waitForFunction(() => { const i = document.querySelector('#viewer img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 });
  await page.waitForTimeout(500);
  await shot(page, 'viewer');
  check('viewer shows the photo', true);
  await page.locator('#viewback').tap();
  await page.locator('#galclose').tap();
  await page.waitForTimeout(500);
  await ctl(page, 'settings').tap();
  await page.waitForFunction(() => /Diagnostics|Copy/.test(document.getElementById('settings').textContent), null, { timeout: 8000 });
  await page.waitForTimeout(400);
  await shot(page, 'settings');
  check('settings open', true);
  await page.locator('#setclose').tap();
  await page.waitForTimeout(500);

  console.log('W3 portrait, night, QR');
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await setMode(page, 'portrait');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
  await shot(page, 'portrait-live');
  let n = await count(page);
  await shutter(page); await waitCount(page, n + 1, 60000); await waitIdle(page, 60000);
  recs = await records(page);
  check('portrait saved', recs[0].mode === 'portrait' && recs[0].w === 960, JSON.stringify(recs[0]));
  const blurred = await page.evaluate(() => /No person|not available/.test(document.getElementById('toast').textContent));
  check('the subject was found', !blurred, await page.locator('#toast').textContent());
  await page.evaluate(() => { window.__mock.image = null; window.__mock.dim = 0.25; });
  await setMode(page, 'night');
  n = await count(page);
  await shutter(page); await waitCount(page, n + 1, 90000); await waitIdle(page, 60000);
  recs = await records(page);
  check('night saved', recs[0].mode === 'night', JSON.stringify(recs[0]));
  await page.evaluate(async () => { window.__mock.dim = 1; window.__mock.image = await window.__mock.loadImage('/fx/qr.png'); });
  await setMode(page, 'photo');
  await page.locator('.zchip', { hasText: '.5' }).tap(); // whole code in view
  await page.waitForFunction(() => !document.getElementById('qr').hidden, null, { timeout: 15000 }).catch(() => {});
  check('QR code read', (await page.locator('#qrtext').textContent()) === 'example.com/hello', await page.locator('#qrtext').textContent());

  console.log('W4 offline');
  await page.waitForFunction(async () => { const k = await caches.keys(); return k.length === 1 && (await (await caches.open(k[0])).keys()).length > 5; }, null, { timeout: 30000 });
  await page.close();
  stopServer();
  await new Promise((r) => setTimeout(r, 500));
  page = await open(ctx);
  check('starts with no server at all', true);
  n = await count(page);
  await shutter(page); await waitCount(page, n + 1); await waitIdle(page);
  check('and takes a photo', (await count(page)) === n + 1);
  check('no errors in the console', page.errors.filter((e) => !/version\.json|Failed to load|access control/.test(e)).length === 0, page.errors.join(' | '));
} finally {
  await browser.close();
  stopServer();
}
const r = summary();
console.log('\n' + r.passes + ' passed, ' + r.failures + ' failed');
process.exit(r.failures ? 1 : 0);
