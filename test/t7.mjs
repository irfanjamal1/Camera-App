// Group 7: real sensor resolution. The other groups run a scaled-down camera for speed; this one
// feeds full 12 MP frames (4032x3024, as an iPhone does in the photo modes) through the still paths.
import { startServer, stopServer, launch, open, ready, count, waitCount, waitIdle, records, clearStore, samples, setMode, shutter, ctl, color, MARK, check, summary, dump } from './h.mjs';
await startServer();
const browser = await launch();
try {
  const page = await open(browser, { init: () => { const t = setInterval(() => { if (window.__mock) { window.__mock.maxDim = 4032; window.__mock.maxFps = 6; clearInterval(t); } }, 0); } });
  // make sure the override was in place before the camera opened; reopen otherwise
  const dims = await page.evaluate(() => ({ w: document.getElementById('v').videoWidth, h: document.getElementById('v').videoHeight }));
  if (dims.w !== 3024) {
    await page.evaluate(() => { window.__mock.maxDim = 4032; window.__mock.maxFps = 6; });
    await page.locator('#flip').tap(); await page.waitForTimeout(1500); await page.locator('#flip').tap();
    await page.waitForFunction(() => document.getElementById('v').videoWidth === 3024, null, { timeout: 30000 });
    await ready(page);
  }
  const d2 = await page.evaluate(() => ({ w: document.getElementById('v').videoWidth, h: document.getElementById('v').videoHeight }));
  console.log('T40 full-resolution stills (camera frame ' + d2.w + 'x' + d2.h + ')');
  check('camera delivers 12 MP frames', d2.w === 3024 && d2.h === 4032, JSON.stringify(d2));

  let t = Date.now();
  await shutter(page); await waitCount(page, 1, 60000); await waitIdle(page, 60000);
  let recs = await records(page);
  check('4:3 photo saved at 3024x4032', recs[0].w === 3024 && recs[0].h === 4032 && recs[0].size > 100000, JSON.stringify(recs[0]) + ' ' + (Date.now() - t) + ' ms');
  let s = await samples(page, recs[0].id, [MARK.red, MARK.green, MARK.white]);
  check('picture content is right at full size', color.isRed(s.px[0]) && color.isGreen(s.px[1]) && color.isWhite(s.px[2]), JSON.stringify(s.px));

  await ctl(page, 'aspect').tap(); // 16:9
  await ctl(page, 'filter').tap();
  await page.locator('.chip', { hasText: 'Mono' }).tap();
  await page.locator('#finder').tap({ position: { x: 30, y: 30 } });
  await shutter(page); await waitCount(page, 2, 60000); await waitIdle(page, 60000);
  recs = await records(page);
  check('16:9 filtered photo at 2268x4032', recs[0].w === 2268 && recs[0].h === 4032, JSON.stringify(recs[0]));
  s = await samples(page, recs[0].id, [[0.5, 0.5], [0.2, 0.9]]);
  check('mono filter applied across the whole frame', s.px.every(([r, g, b]) => Math.abs(r - g) < 4 && Math.abs(g - b) < 4), JSON.stringify(s.px));
  await ctl(page, 'filter').tap(); await page.locator('.chip', { hasText: 'Original' }).tap(); await page.locator('#finder').tap({ position: { x: 30, y: 30 } });
  await ctl(page, 'aspect').tap(); // 1:1
  await shutter(page); await waitCount(page, 3, 60000); await waitIdle(page, 60000);
  recs = await records(page);
  check('1:1 photo at 3024x3024', recs[0].w === 3024 && recs[0].h === 3024, JSON.stringify(recs[0]));
  await ctl(page, 'aspect').tap(); // back to 4:3

  console.log('T41 full-resolution portrait');
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await setMode(page, 'portrait');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  t = Date.now();
  await shutter(page); await waitCount(page, 4, 90000); await waitIdle(page, 90000);
  recs = await records(page);
  check('portrait saved at 12 MP', recs[0].mode === 'portrait' && recs[0].w === 3024 && recs[0].h === 4032, JSON.stringify(recs[0]) + ' ' + (Date.now() - t) + ' ms');
  await dump(page, recs[0].id, 'out-portrait-12mp.jpg');

  console.log('T42 full-resolution night');
  await page.evaluate(() => { window.__mock.image = null; window.__mock.dim = 0.25; window.__mock.noise = 0; });
  await setMode(page, 'night');
  t = Date.now();
  await shutter(page); await waitCount(page, 5, 120000); await waitIdle(page, 120000);
  recs = await records(page);
  check('night photo saved (capped near 5 MP)', recs[0].mode === 'night' && recs[0].w * recs[0].h <= 5.1e6 && recs[0].w * recs[0].h > 4e6 && Math.abs(recs[0].w / recs[0].h - 0.75) < 0.01, JSON.stringify(recs[0]) + ' ' + (Date.now() - t) + ' ms');
  await page.evaluate(() => { window.__mock.dim = 1; });

  console.log('T43 full-resolution burst and gallery');
  await setMode(page, 'photo');
  await clearStore(page);
  const box = await page.locator('#shutter').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
  await page.waitForTimeout(6000);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitIdle(page, 60000);
  const n = await count(page);
  check('burst produced several 12 MP shots', n >= 2, 'shots ' + n);
  recs = await records(page);
  check('every burst frame is full size', recs.every((r) => r.w === 3024 && r.h === 4032 && r.mode === 'burst'), JSON.stringify(recs.map((r) => r.w + 'x' + r.h)));
  await page.locator('#gal').tap();
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile img').length > 0, null, { timeout: 15000 });
  check('gallery lists them with thumbnails', (await page.locator('#galgrid .tile img').count()) === n);
  await page.locator('#galclose').tap();

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0);
  const mem = await page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1));
  console.log('  js heap after run: ' + mem + ' MB');
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
