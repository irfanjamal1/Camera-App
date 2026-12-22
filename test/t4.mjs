// Group 4: Night (multi-frame stacking) and Pano (sweep stitching).
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, clearStore, samples, setMode, shutter, ctl, color, MARK, check, summary, dump, patchStats } from './h.mjs';
await startServer();
const browser = await launch();
try {
  const page = await open(browser);

  console.log('T15 night');
  // A dark, noisy, hand-shaken scene.
  await page.evaluate(() => { const m = window.__mock; m.dim = 0.22; m.noise = 26; m.shake = 4; });
  await page.waitForTimeout(500);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  let recs = await records(page);
  const FLAT = [0.52, 0.3, 0.14, 0.1]; // smooth part of the scene: its variation is almost all noise
  const single = await patchStats(page, recs[0].id, FLAT);
  await dump(page, recs[0].id, 'out-night-single.jpg');
  await setMode(page, 'night');
  await page.evaluate(() => { window.__mock.applied.length = 0; });
  await shutter(page);
  await page.waitForTimeout(700);
  check('progress shown while capturing', /Hold still/.test(await page.locator('#busytext').textContent()), await page.locator('#busytext').textContent());
  await waitCount(page, 2, 60000); await waitIdle(page, 60000);
  recs = await records(page);
  const night = recs[0];
  const stacked = await patchStats(page, night.id, FLAT);
  await dump(page, night.id, 'out-night.jpg');
  const applied = await page.evaluate(() => window.__mock.applied.map((a) => JSON.stringify(a)).join(' '));
  check('camera slowed for longer exposures, then restored', /"frameRate":\{"ideal":5\}/.test(applied) && /"frameRate":\{"ideal":30\}/.test(applied), applied.slice(0, 400));
  check('night photo saved', night.mode === 'night' && night.w === 960 && night.h === 1280, JSON.stringify(night));
  const snrSingle = single.mean / single.std;
  const snrNight = stacked.mean / stacked.std;
  console.log('   single: mean', single.mean.toFixed(1), 'noise', single.std.toFixed(2), '| night: mean', stacked.mean.toFixed(1), 'noise', stacked.std.toFixed(2), '| SNR', snrSingle.toFixed(1), '->', snrNight.toFixed(1));
  check('brighter than a single frame', stacked.mean > single.mean * 1.5, single.mean + ' -> ' + stacked.mean);
  check('signal-to-noise at least doubled', snrNight > snrSingle * 2, snrSingle + ' -> ' + snrNight);
  // Edges must stay crisp despite the simulated hand shake (frames were aligned).
  const edge = await page.evaluate(async (id) => {
    const rec = await window.__cam.store.get(id);
    const bmp = await createImageBitmap(rec.blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
    // horizontal profile across the right edge of the red block (x = 0.28 W) at y = 0.11 H
    const y = Math.round(0.11 * c.height), x0 = Math.round(0.28 * c.width) - 20;
    const d = ctx.getImageData(x0, y, 40, 1).data;
    const prof = []; for (let i = 0; i < 40; i++) prof.push(d[i * 4] - d[i * 4 + 2]); // red minus blue
    let maxStep = 0; for (let i = 3; i < 40; i++) maxStep = Math.max(maxStep, Math.abs(prof[i] - prof[i - 3]));
    return { maxStep, span: Math.max(...prof) - Math.min(...prof) };
  }, night.id);
  check('edges stay sharp (frames aligned, not smeared)', edge.maxStep > edge.span * 0.6, JSON.stringify(edge));
  await page.evaluate(() => { const m = window.__mock; m.dim = 1; m.noise = 0; m.shake = 0; });

  console.log('T16 pano');
  await clearStore(page);
  // Wide synthetic scene with plenty of detail.
  await page.evaluate(async () => {
    const W = 6400, H = 1280;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#31507a'); g.addColorStop(0.5, '#9a8f6a'); g.addColorStop(1, '#3f6b4c');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    let s = 77; const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 900; i++) {
      x.fillStyle = `hsl(${Math.floor(r() * 360)},${40 + r() * 50}%,${25 + r() * 55}%)`;
      const px = r() * W, py = r() * H, sz = 14 + r() * 90;
      if (r() < 0.5) x.fillRect(px, py, sz, sz * (0.4 + r())); else { x.beginPath(); x.arc(px, py, sz / 2, 0, 7); x.fill(); }
    }
    x.fillStyle = '#fff'; x.font = 'bold 90px sans-serif';
    for (let i = 0; i < 16; i++) x.fillText('P' + i, i * 400 + 60, 200 + (i % 4) * 280);
    window.__wide = c;
    window.__mock.pan = { image: await createImageBitmap(c), x: 400, y: 0, speed: 0 };
  });
  await setMode(page, 'pano');
  check('pano stream is 4:3', await page.evaluate(() => { const v = window.__mock.gum.at(-1).video; return v.width.ideal === 1920 && v.height.ideal === 1440; }));
  await page.waitForTimeout(500);

  async function sweep(startX, speed, ms, yDrift = 0) {
    await page.evaluate(([x]) => { window.__mock.pan.x = x; window.__mock.pan.speed = 0; window.__mock.pan.y = 0; }, [startX]);
    await page.waitForTimeout(400);
    const n0 = await count(page);
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.evaluate(([sp]) => { window.__mock.pan.speed = sp; }, [speed]);
    if (yDrift) {
      const steps = 20;
      for (let i = 0; i < steps; i++) { await page.waitForTimeout(ms / steps); await page.evaluate(([y]) => { window.__mock.pan.y = y; }, [(yDrift * (i + 1)) / steps]); }
    } else await page.waitForTimeout(ms);
    const shot = await page.screenshot();
    const endX = await page.evaluate(() => { window.__mock.pan.speed = 0; return window.__mock.pan.x; });
    await page.waitForTimeout(250);
    if (await page.evaluate(() => !!window.__cam.session)) await shutter(page);
    await waitIdle(page, 30000);
    await waitCount(page, n0 + 1, 10000);
    const rec = (await records(page))[0];
    // Compare with the true strip of the wide scene.
    const cmp = await page.evaluate(async ([id, x0, x1]) => {
      const rec = await window.__cam.store.get(id);
      const bmp = await createImageBitmap(rec.blob);
      const wide = window.__wide;
      const lo = Math.min(x0, x1), hi = Math.max(x0, x1) + 960;
      const gw = 400, gh = 100;
      const toGray = (src, sx, sy, sw, sh) => { const c = document.createElement('canvas'); c.width = gw; c.height = gh; const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, sx, sy, sw, sh, 0, 0, gw, gh); const d = ctx.getImageData(0, 0, gw, gh).data; const g = new Float32Array(gw * gh); for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; return g; };
      // the pano may be cropped vertically by a few px; compare the central band
      const a = toGray(bmp, 0, bmp.height * 0.1, bmp.width, bmp.height * 0.8);
      const b = toGray(wide, lo, wide.height * 0.1, hi - lo, wide.height * 0.8);
      let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; } ma /= a.length; mb /= b.length;
      let num = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { const p = a[i] - ma, q = b[i] - mb; num += p * q; da += p * p; db += q * q; }
      return { w: bmp.width, h: bmp.height, expect: hi - lo, zncc: num / Math.sqrt(da * db) };
    }, [rec.id, startX, endX]);
    return { rec, cmp, shot, endX };
  }

  let r = await sweep(400, 330, 6000);
  (await import('node:fs')).writeFileSync('shot-pano.png', r.shot);
  await dump(page, r.rec.id, 'out-pano-right.jpg');
  console.log('   rightward:', JSON.stringify(r.cmp));
  check('rightward sweep: stitched width matches the distance moved', Math.abs(r.cmp.w - r.cmp.expect) < r.cmp.expect * 0.03, r.cmp.w + ' vs ' + r.cmp.expect);
  check('rightward sweep: picture matches the real scene', r.cmp.zncc > 0.9, String(r.cmp.zncc));
  check('pano saved with mode pano', r.rec.mode === 'pano' && r.rec.mime === 'image/jpeg');

  r = await sweep(3600, -330, 6000);
  await dump(page, r.rec.id, 'out-pano-left.jpg');
  console.log('   leftward:', JSON.stringify(r.cmp));
  check('leftward sweep: width matches', Math.abs(r.cmp.w - r.cmp.expect) < r.cmp.expect * 0.03, r.cmp.w + ' vs ' + r.cmp.expect);
  check('leftward sweep: picture matches', r.cmp.zncc > 0.9, String(r.cmp.zncc));

  r = await sweep(800, 300, 5000, 40);
  await dump(page, r.rec.id, 'out-pano-drift.jpg');
  console.log('   with vertical drift:', JSON.stringify(r.cmp));
  check('sweep with vertical drift still stitches and crops the uneven edge', r.cmp.w > 1800 && r.cmp.h < 1280 && r.cmp.h > 1100, r.cmp.w + 'x' + r.cmp.h);

  console.log('T16b pano without moving');
  const n0 = await count(page);
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
  await page.waitForTimeout(1200);
  await shutter(page);
  await waitIdle(page);
  check('no panorama saved when the camera never moved', (await count(page)) === n0);
  check('explains why', /sideways/.test(await page.locator('#toast').textContent()), await page.locator('#toast').textContent());

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
