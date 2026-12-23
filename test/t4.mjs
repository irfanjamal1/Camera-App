// Group 4: Night (multi-frame stacking) and Pano (sweep stitching).
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, clearStore, samples, setMode, shutter, ctl, color, MARK, check, summary, dump, patchStats } from './h.mjs';
import { turningCamera, compareWithScene } from './turn.mjs';
await startServer();
const browser = await launch();
try {
  const page = await open(browser);

  console.log('T15 night');
  // A dark, noisy, hand-shaken scene.
  await page.evaluate(() => { const m = window.__mock; m.dim = 0.22; m.noise = 26; m.shake = 4; });
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.__cam.state.enhance = false; }); // one plain frame to compare with
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  await page.evaluate(() => { window.__cam.state.enhance = true; });
  let recs = await records(page);
  const FLAT = [0.52, 0.3, 0.14, 0.1]; // smooth part of the scene: its variation is almost all noise
  const single = await patchStats(page, recs[0].id, FLAT);
  await dump(page, recs[0].id, 'out-night-single.jpg');
  await page.waitForFunction(() => window.__cam.engine.ready, null, { timeout: 60000 }); // before that Night is the older one, see T15c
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
  check('signal-to-noise at least four times as good', snrNight > snrSingle * 4, snrSingle + ' -> ' + snrNight);
  // Edges must stay crisp despite the simulated hand shake (frames were aligned).
  const edgeOf = (id) => page.evaluate(async (id) => {
    const rec = await window.__cam.store.get(id);
    const bmp = await createImageBitmap(rec.blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
    // horizontal profiles across the right edge of the red block (x = 0.28 W), from y = 0.07 H to 0.15 H; the middle one of 41 rows
    // counts, because the noise in a single row can go either way
    const rows = [];
    for (let k = 0; k <= 40; k++) {
      const d = ctx.getImageData(Math.round(0.28 * c.width) - 20, Math.round((0.07 + k * 0.002) * c.height), 40, 1).data;
      const prof = []; for (let i = 0; i < 40; i++) prof.push(d[i * 4] - d[i * 4 + 2]); // red minus blue
      let maxStep = 0; for (let i = 3; i < 40; i++) maxStep = Math.max(maxStep, Math.abs(prof[i] - prof[i - 3]));
      rows.push({ maxStep, span: Math.max(...prof) - Math.min(...prof) });
    }
    return rows.sort((a, b) => a.maxStep / a.span - b.maxStep / b.span)[20];
  }, id);
  const edge = await edgeOf(night.id);
  // By the shake alone good photos lie between 0.58 and 0.77, frames put together without being aligned between 0.34 and 0.53.
  check('edges stay sharp (frames aligned, not smeared)', edge.maxStep > edge.span * 0.55, JSON.stringify(edge));

  console.log('T15b night without the photo engine, while the camera still follows the fingers');
  await page.evaluate(() => {
    window.__cam.state.enhance = false;
    Object.assign(window.__mock, { zoomMs: 500 });
    window.__mock.applied.length = 0;
    const at = (node, type, id, x) => document.getElementById(node).dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: 300, bubbles: true }));
    at('finder', 'pointerdown', 1, 60); at('finder', 'pointerdown', 2, 160); at('finder', 'pointermove', 2, 210);
    window.__lead = window.__cam.camera.lead;
    at('shutter', 'pointerdown', 9, 0); at('shutter', 'pointerup', 9, 0);
    at('finder', 'pointerup', 2, 210); at('finder', 'pointerup', 1, 60);
  });
  await waitCount(page, 3, 60000); await waitIdle(page, 60000);
  const [late] = await records(page);
  const byPage = await patchStats(page, late.id, FLAT);
  const [lead, view, rates] = await page.evaluate(() => [window.__lead, window.__mock.current.st.view, window.__mock.applied.map((a) => a.frameRate && a.frameRate.ideal).filter(Boolean)]);
  check('it shows all of what the camera shows by then, not a part of it', late.mode === 'night' && lead > 1.4 && view > 1.4 && late.w === 960 && late.h === 1280, JSON.stringify([late, lead, view]));
  check('brighter and cleaner than a single frame', byPage.mean > single.mean * 1.5 && byPage.mean / byPage.std > snrSingle * 2, JSON.stringify([byPage.mean, byPage.std, snrSingle]));
  check('the frame rate is restored', rates[0] === 5 && rates.at(-1) === 30, JSON.stringify(rates));
  await page.evaluate(() => { window.__cam.state.enhance = true; window.__mock.zoomMs = 15; window.__cam.state.zoom = 1; window.__cam.camera.setZoom(1); });
  await page.evaluate(() => { const m = window.__mock; m.dim = 1; m.noise = 0; m.shake = 0; });

  console.log('T15c night without the photo engine ("Enhance photos" off, iOS 16 and older)');
  let older = 0;
  page.on('console', (m) => { if (/night stack/.test(m.text())) older++; });
  await page.evaluate(() => { window.__cam.state.enhance = false; Object.assign(window.__mock, { dim: 0.22, noise: 26, shake: 4 }).applied.length = 0; });
  await page.waitForTimeout(500);
  const had = await count(page);
  await shutter(page); await waitCount(page, had + 1, 60000); await waitIdle(page, 60000);
  const [plain] = await records(page);
  const onPage = await patchStats(page, plain.id, FLAT);
  const plainEdge = await edgeOf(plain.id);
  await dump(page, plain.id, 'out-night-page.jpg');
  const paces = await page.evaluate(() => window.__mock.applied.map((a) => a.frameRate && a.frameRate.ideal).filter(Boolean));
  console.log('   mean', onPage.mean.toFixed(1), 'noise', onPage.std.toFixed(2), '| SNR', snrSingle.toFixed(1), '->', (onPage.mean / onPage.std).toFixed(1), '| edge', JSON.stringify(plainEdge));
  check('the page puts the frames together itself', older === 1 && plain.mode === 'night' && plain.w === 960 && plain.h === 1280, older + ' ' + JSON.stringify(plain));
  check('brighter than a single frame, and at least twice as clean', onPage.mean > single.mean * 1.5 && onPage.mean / onPage.std > snrSingle * 2, JSON.stringify([single, onPage]));
  check('its edges stay sharp too', plainEdge.maxStep > plainEdge.span * 0.6, JSON.stringify(plainEdge));
  check('the camera is back at its frame rate', paces[0] === 5 && paces.at(-1) === 30, JSON.stringify(paces));
  await page.evaluate(() => { window.__cam.state.enhance = true; Object.assign(window.__mock, { dim: 1, noise: 0, shake: 0 }); });

  console.log('T16 pano');
  await clearStore(page);
  // A wide scene with plenty of detail around a camera that turns.
  await turningCamera(page);
  await setMode(page, 'pano');
  check('pano stream is 4:3', await page.evaluate(() => { const v = window.__mock.asked.at(-1); return v.width === 1920 && v.height === 1440; }));
  await page.waitForTimeout(500);

  async function sweep(startX, speed, ms, yDrift = 0) {
    await page.evaluate(([x]) => { Object.assign(window.__turn, { x, y: 0, speed: 0 }); }, [startX]);
    await page.waitForTimeout(400);
    const n0 = await count(page);
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.evaluate(([sp]) => { window.__turn.speed = sp; }, [speed]);
    if (yDrift) {
      const steps = 20;
      for (let i = 0; i < steps; i++) { await page.waitForTimeout(ms / steps); await page.evaluate(([y]) => { window.__turn.y = y; }, [(yDrift * (i + 1)) / steps]); }
    } else await page.waitForTimeout(ms);
    const shot = await page.screenshot();
    const endX = await page.evaluate(() => { window.__turn.speed = 0; return window.__turn.x; });
    await page.waitForTimeout(250);
    if (await page.evaluate(() => !!window.__cam.session)) await shutter(page);
    await waitIdle(page, 30000);
    await waitCount(page, n0 + 1, 10000);
    const rec = (await records(page))[0];
    return { rec, cmp: await compareWithScene(page, rec.id, startX, endX), shot, endX };
  }

  // The likeness of the whole does not notice a strip without a picture, or one that sits a little too low.
  const joined = ({ jump: j, black }) => check('no strip is missing or out of place', j.n > 60 && j.p95 < 2 && j.max < 4 && black === 0, JSON.stringify([j, black]));
  let r = await sweep(900, 330, 6000);
  (await import('node:fs')).writeFileSync('shot-pano.png', r.shot);
  await dump(page, r.rec.id, 'out-pano-right.jpg');
  console.log('   rightward:', JSON.stringify(r.cmp));
  check('rightward sweep: stitched width matches the distance moved', Math.abs(r.cmp.w - r.cmp.expect) < r.cmp.expect * 0.03, r.cmp.w + ' vs ' + r.cmp.expect);
  check('rightward sweep: picture matches the real scene', r.cmp.zncc > 0.9, String(r.cmp.zncc));
  joined(r.cmp);
  check('pano saved with mode pano', r.rec.mode === 'pano' && r.rec.mime === 'image/jpeg');

  r = await sweep(4000, -330, 6000);
  await dump(page, r.rec.id, 'out-pano-left.jpg');
  console.log('   leftward:', JSON.stringify(r.cmp));
  check('leftward sweep: width matches', Math.abs(r.cmp.w - r.cmp.expect) < r.cmp.expect * 0.03, r.cmp.w + ' vs ' + r.cmp.expect);
  check('leftward sweep: picture matches', r.cmp.zncc > 0.9, String(r.cmp.zncc));
  joined(r.cmp);

  r = await sweep(1300, 300, 5000, 40);
  await dump(page, r.rec.id, 'out-pano-drift.jpg');
  console.log('   with vertical drift:', JSON.stringify(r.cmp));
  check('and matches the scene', Math.abs(r.cmp.w - r.cmp.expect) < r.cmp.expect * 0.03 && r.cmp.zncc > 0.9, JSON.stringify([r.cmp.w, r.cmp.expect, r.cmp.zncc]));
  joined(r.cmp);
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
