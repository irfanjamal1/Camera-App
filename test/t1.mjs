// Group 1: photo capture, aspect, filters, zoom/lenses, front camera, timer, flash, burst.
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, clearStore, samples, setMode, shutter, ctl, color, MARK, check, summary } from './h.mjs';
await startServer();
const browser = await launch();
try {
  const page = await open(browser);

  console.log('T1 basic photo');
  await shutter(page);
  await waitCount(page, 1); await waitIdle(page);
  let recs = await records(page);
  let s = await samples(page, recs[0].id, [MARK.red, MARK.green, MARK.white]);
  check('saved one JPEG', recs.length === 1 && recs[0].mime === 'image/jpeg' && recs[0].thumb > 500, JSON.stringify(recs[0]));
  check('3:4 portrait frame', s.w === 960 && s.h === 1280, s.w + 'x' + s.h);
  check('orientation: red top-left, green top-right, white bottom-left', color.isRed(s.px[0]) && color.isGreen(s.px[1]) && color.isWhite(s.px[2]), JSON.stringify(s.px));
  check('gallery button shows count', (await page.locator('#galcount').textContent()) === '1');

  console.log('T2 aspect ratios');
  await clearStore(page);
  await ctl(page, 'aspect').tap();
  check('aspect chip says 16:9', (await ctl(page, 'aspect').textContent()).includes('16:9'));
  await page.waitForTimeout(200);
  const f169 = await page.evaluate(() => { const r = document.getElementById('finder').getBoundingClientRect(); return r.width / r.height; });
  check('finder is 9:16', Math.abs(f169 - 9 / 16) < 0.01, String(f169));
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  check('16:9 crop saved (720x1280)', recs[0].w === 720 && recs[0].h === 1280, recs[0].w + 'x' + recs[0].h);
  await ctl(page, 'aspect').tap();
  await page.waitForTimeout(150);
  await shutter(page); await waitCount(page, 2); await waitIdle(page);
  recs = await records(page);
  check('1:1 crop saved (960x960)', recs[0].w === 960 && recs[0].h === 960, recs[0].w + 'x' + recs[0].h);
  await ctl(page, 'aspect').tap(); // back to 4:3
  check('aspect back to 4:3', (await ctl(page, 'aspect').textContent()).includes('4:3'));

  console.log('T3 filters and exposure');
  await clearStore(page);
  await ctl(page, 'filter').tap();
  await page.locator('.chip', { hasText: 'Mono' }).tap();
  const css = await page.evaluate(() => document.getElementById('v').style.filter);
  check('preview shows the mono filter', css.includes('grayscale'), css);
  await page.locator('#finder').tap({ position: { x: 100, y: 100 } }); // closes the tray
  check('tray closed by tapping the viewfinder', await page.locator('#tray').isHidden());
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  s = await samples(page, recs[0].id, [MARK.red, MARK.green]);
  const gray = (p) => Math.abs(p[0] - p[1]) < 10 && Math.abs(p[1] - p[2]) < 10;
  check('saved photo is monochrome', gray(s.px[0]) && gray(s.px[1]), JSON.stringify(s.px));
  await ctl(page, 'filter').tap();
  await page.locator('.chip', { hasText: 'Original' }).tap();
  await page.locator('#finder').tap({ position: { x: 100, y: 100 } });
  // exposure
  await page.evaluate(() => { window.__cam.state.ev = 1; });
  await ctl(page, 'ev').tap(); // opens the tray, slider reflects 1
  const evv = await page.locator('#tray input[type=range]').inputValue();
  check('exposure slider reflects the state', evv === '1', evv);
  await page.locator('#tray input[type=range]').evaluate((n) => { n.value = '1'; n.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#finder').tap({ position: { x: 100, y: 100 } });
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  s = await samples(page, recs[0].id, [[0.5, 0.45]]);
  await page.evaluate(() => { window.__cam.state.ev = 0; });
  await ctl(page, 'ev').tap();
  await page.locator('#tray .chip', { hasText: 'Reset' }).tap();
  await page.locator('#finder').tap({ position: { x: 100, y: 100 } });
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  const s0 = await samples(page, recs[0].id, [[0.5, 0.45]]);
  const lum = (p) => p[0] + p[1] + p[2];
  check('+1 EV photo is brighter than 0 EV', lum(s.px[0]) > lum(s0.px[0]) * 1.25, lum(s.px[0]) + ' vs ' + lum(s0.px[0]));

  console.log('T4 zoom / lenses');
  const chips = await page.locator('.zchip').allTextContents();
  check('lens chips .5 / 1x / 2 / 3 / 5', chips.join(',') === '.5,1\u00d7,2,3,5', chips.join(','));
  await page.evaluate(() => { window.__mock.applied.length = 0; });
  await page.locator('.zchip', { hasText: '.5' }).tap();
  await page.waitForTimeout(250);
  let applied = await page.evaluate(() => JSON.stringify(window.__mock.applied));
  check('0.5x asks the camera for zoom 0.5 (ultra-wide lens)', applied.includes('"zoom":0.5'), applied);
  check('active chip shows .5x', (await page.locator('.zchip.on').textContent()) === '.5\u00d7');
  await page.locator('.zchip', { hasText: '3' }).tap();
  await page.waitForTimeout(250);
  check('3x applied', (await page.evaluate(() => window.__mock.current.st.zoom)) === 3);
  // slider: tap the active chip to open, drag to max
  await page.locator('.zchip.on').tap();
  check('zoom slider opens', await page.locator('#zoom input[type=range]').isVisible());
  await page.locator('#zoom input[type=range]').evaluate((n) => { n.value = '1000'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForTimeout(300);
  check('slider reaches max zoom 10', Math.abs((await page.evaluate(() => window.__mock.current.st.zoom)) - 10) < 0.01);
  // pinch
  await page.locator('.zchip', { hasText: '1' }).first().tap();
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const f = document.getElementById('finder');
    const ev = (type, id, x, y) => f.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true, pointerType: 'touch' }));
    ev('pointerdown', 1, 150, 400); ev('pointerdown', 2, 250, 400);
    ev('pointermove', 2, 350, 400); // distance 100 -> 200 : 2x
    ev('pointerup', 1, 150, 400); ev('pointerup', 2, 350, 400);
  });
  await page.waitForTimeout(300);
  const zPinch = await page.evaluate(() => window.__mock.current.st.zoom);
  check('pinch doubles the zoom', Math.abs(zPinch - 2) < 0.05, String(zPinch));
  check('zoom persisted in state', Math.abs((await page.evaluate(() => window.__cam.state.zoom)) - 2) < 0.05);
  await page.locator('.zchip', { hasText: '1' }).first().tap();
  await page.waitForTimeout(200);

  console.log('T5 front camera and mirroring');
  await clearStore(page);
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening);
  await page.waitForTimeout(400);
  check('front camera opened', await page.evaluate(() => window.__mock.gum.at(-1).video.facingMode.ideal === 'user'));
  check('preview is mirrored', (await page.evaluate(() => document.getElementById('v').style.transform)).includes('scaleX(-1)'));
  check('flash still offered (screen flash)', !(await ctl(page, 'flash').isDisabled()));
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  s = await samples(page, recs[0].id, [MARK.red, [1 - MARK.red[0], MARK.red[1]]]);
  check('front photo is NOT mirrored by default', color.isRed(s.px[0]) && !color.isRed(s.px[1]), JSON.stringify(s.px));
  await page.evaluate(() => window.__cam.app.set('mirrorFront', true));
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  s = await samples(page, recs[0].id, [MARK.red, [1 - MARK.red[0], MARK.red[1]]]);
  check('with "Mirror front camera" the photo is mirrored', !color.isRed(s.px[0]) && color.isRed(s.px[1]), JSON.stringify(s.px));
  await page.evaluate(() => window.__cam.app.set('mirrorFront', false));
  await page.locator('#flip').tap();
  await page.waitForFunction(() => !window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening);
  await page.waitForTimeout(400);

  console.log('T6 self-timer');
  await clearStore(page);
  await ctl(page, 'timer').tap();
  check('timer chip says 3s', (await ctl(page, 'timer').textContent()).includes('3s'));
  await shutter(page);
  await page.waitForTimeout(400);
  check('countdown visible', await page.locator('#count').isVisible());
  check('nothing captured yet', (await count(page)) === 0);
  await shutter(page); // cancel
  await page.waitForTimeout(3400);
  check('tapping again cancels the countdown', (await count(page)) === 0 && (await page.locator('#count').isHidden()));
  const t0 = Date.now();
  await shutter(page);
  await waitCount(page, 1, 8000);
  const dt = Date.now() - t0;
  check('captures after ~3s', dt > 2700 && dt < 4800, dt + 'ms');
  await waitIdle(page);
  await ctl(page, 'timer').tap(); await ctl(page, 'timer').tap(); await ctl(page, 'timer').tap(); // 5 -> 10 -> off
  check('timer back to off', (await ctl(page, 'timer').textContent()).includes('Off'));

  console.log('T7 flash');
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  const dark = await samples(page, recs[0].id, [[0.5, 0.45]]);
  await ctl(page, 'flash').tap(); await ctl(page, 'flash').tap(); // off -> auto -> on
  check('flash chip says On', (await ctl(page, 'flash').textContent()).includes('On'));
  await page.evaluate(() => { window.__mock.applied.length = 0; });
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  applied = await page.evaluate(() => window.__mock.applied.map((a) => JSON.stringify(a)).join(' '));
  check('torch switched on then off around the shot', /"torch":true.*"torch":false/.test(applied), applied);
  recs = await records(page);
  const lit = await samples(page, recs[0].id, [[0.5, 0.45]]);
  check('flash photo is brighter', lum(lit.px[0]) > lum(dark.px[0]) + 40, lum(lit.px[0]) + ' vs ' + lum(dark.px[0]));
  check('torch is off afterwards', (await page.evaluate(() => window.__mock.current.st.torch)) === false);
  await ctl(page, 'flash').tap(); // -> off

  console.log('T8 burst (hold the shutter)');
  await clearStore(page);
  await page.locator('#shutter').dispatchEvent('pointerdown', { pointerId: 9, button: 0, bubbles: true });
  await page.waitForTimeout(2200);
  await page.locator('#shutter').dispatchEvent('pointerup', { pointerId: 9, button: 0, bubbles: true });
  await waitIdle(page);
  recs = await records(page);
  check('burst saved several frames', recs.length >= 3 && recs.every((r) => r.mode === 'burst'), recs.length + ' frames');
  const after = await count(page);
  await page.waitForTimeout(500);
  check('burst stops on release', (await count(page)) === after);

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
