// Group 3: Portrait and Cinematic (on-device segmentation).
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, clearStore, samples, videoProbe, setMode, shutter, ctl, color, MARK, check, summary, dump, patchStats } from './h.mjs';
await startServer();
const browser = await launch();
try {
  const page = await open(browser);
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await page.waitForTimeout(300);

  console.log('reference: plain photo of the same scene');
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  let recs = await records(page);
  const refId = recs[0].id;
  const BG = [0.02, 0.03, 0.22, 0.2];   // top-left: flag / background
  const FACE = [0.38, 0.14, 0.22, 0.2]; // the astronaut's face
  const refBg = await patchStats(page, refId, BG);
  const refFace = await patchStats(page, refId, FACE);
  await dump(page, refId, 'out-portrait-ref.jpg');

  console.log('T13 portrait');
  await setMode(page, 'portrait');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  check('live portrait preview is showing', await page.locator('#fx').isVisible());
  check('depth control present', (await ctl(page, 'depth').textContent()).includes('/4'), await ctl(page, 'depth').textContent());
  await page.screenshot({ path: 'shot-portrait.png' });
  await shutter(page);
  await waitCount(page, 2, 30000); await waitIdle(page);
  recs = await records(page);
  const por = recs[0];
  check('portrait saved at full frame size', por.mode === 'portrait' && por.w === 960 && por.h === 1280, JSON.stringify(por));
  const pBg = await patchStats(page, por.id, BG);
  const pFace = await patchStats(page, por.id, FACE);
  await dump(page, por.id, 'out-portrait.jpg');
  console.log('   background sharpness', refBg.sharp.toFixed(2), '->', pBg.sharp.toFixed(2), '| face sharpness', refFace.sharp.toFixed(2), '->', pFace.sharp.toFixed(2));
  check('background is strongly blurred', pBg.sharp < refBg.sharp * 0.35, refBg.sharp + ' -> ' + pBg.sharp);
  check('subject stays sharp', pFace.sharp > refFace.sharp * 0.85, refFace.sharp + ' -> ' + pFace.sharp);
  check('overall brightness unchanged', Math.abs(pBg.mean - refBg.mean) < 25 && Math.abs(pFace.mean - refFace.mean) < 8, JSON.stringify([refBg.mean, pBg.mean, refFace.mean, pFace.mean]));

  console.log('T13b depth control');
  await ctl(page, 'depth').tap();
  await page.locator('#tray input[type=range]').evaluate((n) => { n.value = '1'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); });
  check('depth label shows f/16 at minimum blur', (await ctl(page, 'depth').textContent()).includes('16'), await ctl(page, 'depth').textContent());
  await page.locator('#finder').tap({ position: { x: 60, y: 60 } });
  await shutter(page);
  await waitCount(page, 3, 30000); await waitIdle(page);
  recs = await records(page);
  const lowBg = await patchStats(page, recs[0].id, BG);
  check('less blur at f/16 than at f/4', lowBg.sharp > pBg.sharp * 1.3, pBg.sharp + ' vs ' + lowBg.sharp);
  await ctl(page, 'depth').tap();
  await page.locator('#tray input[type=range]').evaluate((n) => { n.value = '7'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.locator('#finder').tap({ position: { x: 60, y: 60 } });

  console.log('T13c nobody in frame');
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/rocket.png'); });
  await page.waitForTimeout(600);
  await shutter(page);
  await waitCount(page, 4, 30000); await waitIdle(page);
  recs = await records(page);
  const toast = await page.locator('#toast').textContent();
  check('tells the user when no person is found', /No person found/.test(toast), toast);
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });

  console.log('T14 cinematic');
  await clearStore(page);
  await setMode(page, 'cinematic');
  await page.waitForFunction(() => !document.getElementById('fx').hidden && document.getElementById('fx').width > 100, null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  const fxSize = await page.evaluate(() => [document.getElementById('fx').width, document.getElementById('fx').height]);
  check('cinematic canvas is 720x1280', fxSize[0] === 720 && fxSize[1] === 1280, fxSize.join('x'));
  await page.screenshot({ path: 'shot-cinematic.png' });
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 10000 });
  await page.waitForTimeout(3000);
  await shutter(page);
  await waitIdle(page);
  recs = await records(page);
  const v = await videoProbe(page, recs[0].id, []);
  check('cinematic video saved and plays', recs[0].mode === 'cinematic' && v.w === 720 && v.h === 1280 && v.duration > 1.5, JSON.stringify({ w: v.w, h: v.h, d: v.duration, size: v.size }));
  check('cinematic has sound', v.hasAudio === true);
  // background of a decoded frame must be blurred (top right: the 9:16 crop puts hair in the top-left patch;
  // against the face it measures about 0.42 without blur and 0.21 with it)
  const frame = await page.evaluate(async (id) => {
    const rec = await window.__cam.store.get(id);
    const vd = document.createElement('video'); vd.muted = true; vd.src = URL.createObjectURL(rec.blob);
    await new Promise((r) => (vd.onloadeddata = r));
    vd.currentTime = 1.0; await new Promise((r) => { vd.onseeked = r; setTimeout(r, 3000); });
    const c = document.createElement('canvas'); c.width = vd.videoWidth; c.height = vd.videoHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(vd, 0, 0);
    const stat = (rx, ry, rw, rh) => { const x0 = Math.round(rx * c.width), y0 = Math.round(ry * c.height), w = Math.round(rw * c.width), h = Math.round(rh * c.height); const d = ctx.getImageData(x0, y0, w, h).data; const g = new Float32Array(w * h); for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; let lap = 0, n = 0; for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const k = y * w + x; lap += Math.abs(4 * g[k] - g[k - 1] - g[k + 1] - g[k - w] - g[k + w]); n++; } return lap / n; };
    return { bg: stat(0.72, 0.03, 0.26, 0.3), face: stat(0.38, 0.14, 0.22, 0.2), png: c.toDataURL('image/jpeg', 0.85) };
  }, recs[0].id);
  (await import('node:fs')).writeFileSync('out-cinematic-frame.jpg', Buffer.from(frame.png.split(',')[1], 'base64'));
  console.log('   cinematic frame: background sharpness', frame.bg.toFixed(2), 'face', frame.face.toFixed(2));
  check('recorded frames have blurred background, sharp subject', frame.bg < frame.face * 0.3, JSON.stringify([frame.bg, frame.face]));

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
