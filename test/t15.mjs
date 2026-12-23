// Group 15: the camera feels instant and never gets stuck. Changing mode without reopening the camera, the
// last picture instead of a black viewfinder, the early request of boot.js, cameras that do not answer, the
// front camera that takes the page down, zooming with the fingers, battery, system photos.
//   node t15.mjs [T150 T159 ...]   only these parts (two halves can run at the same time, with another TEST_PORT)
import { startServer, stopServer, launch, open, ready, waitCount, waitIdle, records, setMode, shutter, samples, color, MARK, check, summary, BASE } from './h.mjs';
await startServer();
const browser = await launch();
const opens = (page) => page.evaluate(() => window.__mock.asked.filter((a) => a.how === 'open').length);
const asked = (page) => page.evaluate(() => window.__mock.asked.map((a) => a.how + ' ' + a.width + 'x' + a.height + '@' + a.fps));
const mock = (page, o) => page.evaluate((o) => void Object.assign(window.__mock, o), o);
const size = (page) => page.evaluate(() => { const v = document.getElementById('v'); return v.videoWidth + 'x' + v.videoHeight; });
const settled = (page) => page.waitForFunction(() => { const c = window.__cam.camera; return c.live && !c.queued && !c.opening && document.getElementById('freeze').hidden; }, null, { timeout: 15000 });
const alive = (page) => page.evaluate(() => window.__mock.tracks.filter((t) => t.track.readyState === 'live').length);
const hide = (page, on) => page.evaluate((on) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => on }); document.dispatchEvent(new Event('visibilitychange')); }, on);
const remember = (page, o) => page.evaluate((o) => localStorage.setItem('cam.settings.v2', JSON.stringify({ ...JSON.parse(localStorage.getItem('cam.settings.v2') || '{}'), ...o })), o);
/** Load the page again, but keep the app script back until the returned function is called. */
async function slowApp(page) {
  let go;
  const gate = new Promise((r) => (go = r));
  await page.unroute('**/assets/app-*.js');
  await page.route('**/assets/app-*.js', async (r) => { await gate; await r.continue().catch(() => {}); });
  await page.goto(BASE + '/app/index.html', { waitUntil: 'commit' });
  await page.waitForTimeout(700);
  return go;
}
const tapMode = (page, mode) => page.evaluate((m) => document.querySelector(`.mode[data-mode="${m}"]`).click(), mode);
/** Mean brightness of the middle of the viewfinder, as it is on the screen (0 to 255). */
async function seen(page) {
  const b = await page.locator('#finder').boundingBox();
  const png = await page.screenshot({ clip: { x: b.x + b.width * 0.3, y: b.y + b.height * 0.3, width: b.width * 0.4, height: b.height * 0.25 } });
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
    return Math.round(s / 768);
  }, png.toString('base64'));
}

const only = process.argv.slice(2);
const part = (ids, fn) => (!only.length || ids.split(' ').some((i) => only.includes(i)) ? fn() : null);
let page;
let before;
let shown;
let light;
let was;

try {
  await part('T150', async () => {
    console.log('T150 changing mode at the real sizes of an iPhone');
    page = await open(browser, { init: () => { window.__mock.maxDim = 4032; window.__mock.maxFps = 5; } });
    check('starts with the full photo size', (await size(page)) === '3024x4032', await size(page));
    for (const [mode, want] of [['video', '1080x1920'], ['pano', '1440x1920'], ['cinematic', '1080x1920'], ['photo', '3024x4032']]) {
      await tapMode(page, mode);
      await settled(page);
      check(mode + ': pictures of the right size from the running camera', (await size(page)) === want && (await opens(page)) === 1, (await size(page)) + ', ' + (await asked(page)).join(' | '));
    }
    await shutter(page); await waitCount(page, 1, 30000); await waitIdle(page);
    const [shot] = await records(page);
    check('a photo after that has all its pixels', shot.w === 3024 && shot.h === 4032, shot.w + 'x' + shot.h);
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });

  await part('T151 T152 T153', async () => {
    console.log('T151 the last picture stays on screen while the camera switches');
    page = await open(browser);
    // Every mode once, so that the app knows what this (scaled down) camera makes of each request.
    for (const m of ['video', 'pano', 'photo']) await setMode(page, m);
    before = await opens(page);
    await mock(page, { tuneMs: 900 });
    await tapMode(page, 'video');
    await page.waitForTimeout(150);
    shown = await page.locator('#freeze').isVisible();
    light = await seen(page);
    check('changing the running camera: a picture, not black', light > 40 && shown, light + ', frozen: ' + shown);
    await settled(page);
    check('then the live picture of the new mode', (await size(page)) === '720x1280' && (await opens(page)) === before, await size(page));
    await mock(page, { tuneMs: 0, openMs: 2500 });
    await page.locator('#flip').tap();
    await page.waitForTimeout(150);
    shown = await page.locator('#freeze').isVisible();
    light = await seen(page);
    check('flipping: a picture, not black', light > 40 && shown, light + ', frozen: ' + shown);
    check('and it is the picture of the old camera, unmirrored', (await page.evaluate(() => document.getElementById('freeze').style.transform)) === '');
    await settled(page);
    check('then the front camera, live and mirrored', await page.evaluate(() => window.__cam.camera.front && document.getElementById('v').style.transform.includes('scaleX(-1)')));
    await page.locator('#flip').tap();
    await page.waitForTimeout(150);
    check('flipping back: mirrored like the live picture was', (await page.evaluate(() => document.getElementById('freeze').style.transform)).includes('scaleX(-1)'));
    await settled(page);
    await hide(page, true);
    await page.waitForFunction(() => !window.__cam.camera.live);
    await page.waitForTimeout(300);
    await hide(page, false);
    await page.waitForTimeout(120);
    shown = await page.evaluate(() => !document.getElementById('freeze').hidden && !window.__cam.camera.live);
    light = await seen(page);
    check('coming back to the app: a picture, not black', light > 40 && shown, light + ', frozen: ' + shown);
    await settled(page);
    check('then live again', await page.evaluate(() => window.__cam.camera.live));
    await hide(page, true); await hide(page, false);
    await settled(page);
    check('away and straight back leaves no frozen picture', await page.evaluate(() => window.__cam.camera.live && document.getElementById('freeze').hidden));

    console.log('T152 when the running camera cannot be changed');
    await mock(page, { openMs: 0 });
    await setMode(page, 'photo');
    before = await opens(page);
    await mock(page, { refuseSize: true });
    await tapMode(page, 'video'); await settled(page);
    check('refused: opened again', (await opens(page)) === before + 1 && (await size(page)) === '720x1280', (await asked(page)).slice(-3).join(' | '));
    await mock(page, { refuseSize: false, deafSize: true });
    const t0 = Date.now();
    await tapMode(page, 'photo'); await settled(page);
    check('confirmed but the pictures did not change: opened again', (await opens(page)) === before + 2 && (await size(page)) === '960x1280', (await size(page)) + ' after ' + (Date.now() - t0) + ' ms');
    await mock(page, { deafSize: false });
    let n = (await asked(page)).length;
    await tapMode(page, 'video'); await settled(page);
    check('after two failures in a row it is not tried again', (await asked(page)).slice(n).every((a) => a.startsWith('open')) && (await size(page)) === '720x1280', (await asked(page)).slice(n).join(' | '));
    await page.context().close();
    page = await open(browser);
    for (const m of ['video', 'photo']) await setMode(page, m);
    before = await opens(page);
    await mock(page, { hangApply: true });
    await tapMode(page, 'video');
    await settled(page);
    check('camera settings that never answer: opened again', (await opens(page)) === before + 1 && (await size(page)) === '720x1280', (await asked(page)).slice(-2).join(' | '));
    await mock(page, { hangApply: false });
    await tapMode(page, 'photo'); await settled(page);
    before = await opens(page);
    await page.evaluate(() => { Object.defineProperty(window.__mock.current.track, 'muted', { get: () => true, configurable: true }); });
    await tapMode(page, 'video'); await settled(page);
    check('an interrupted camera is opened again, not changed', (await opens(page)) === before + 1);

    console.log('T153 fast taps through the modes');
    for (const m of ['lapse', 'pano', 'photo']) await setMode(page, m);
    await mock(page, { tuneMs: 150 });
    before = await opens(page);
    for (const m of ['video', 'pano', 'photo', 'lapse', 'pano']) { await tapMode(page, m); await page.waitForTimeout(60); }
    await settled(page);
    check('ends with the last mode and its pictures, without reopening', (await size(page)) === '960x1280' && (await page.evaluate(() => window.__cam.state.mode === 'pano' && window.__cam.camera.req.width === 1920 && window.__cam.camera.req.height === 1440)) && (await opens(page)) === before, (await asked(page)).slice(-6).join(' | '));
    await tapMode(page, 'video');
    await settled(page);
    await mock(page, { zoomMs: 300, applied: [] }); // camera settings take a moment
    await page.evaluate(() => document.querySelector('.ctl[data-id="torch"]').click());
    await page.waitForTimeout(100);
    await tapMode(page, 'photo');
    await settled(page);
    await page.waitForTimeout(900);
    const lit = await page.evaluate(() => ({ mode: window.__cam.state.mode, asked: JSON.stringify(window.__mock.applied.map((a) => (a.advanced || [{}])[0].torch)), on: window.__mock.current.st.torch }));
    check('the light goes off with the mode, even while it is still being switched on', lit.mode === 'photo' && /true/.test(lit.asked) && lit.on === false, JSON.stringify(lit));
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });

  await part('T154', async () => {
    console.log('T154 iOS 17: the camera is opened again for every change, as before');
    page = await open(browser, { init: () => { window.__mock.oldIOS = true; } });
    for (const m of ['video', 'photo', 'video']) await setMode(page, m);
    check('no size change of a running camera', (await asked(page)).every((a) => a.startsWith('open')) && (await opens(page)) === 4, (await asked(page)).join(' | '));
    await mock(page, { openMs: 900 });
    await tapMode(page, 'photo');
    await page.waitForTimeout(150);
    check('but the last picture is shown there too', (await seen(page)) > 40, String(await seen(page)));
    await settled(page);
    await page.context().close();
  });

  await part('T155 T157', async () => {
    console.log('T155 the camera is asked for before the app is there');
    page = await open(browser);
    await page.evaluate(() => localStorage.clear()); // as if it had never been here
    let go = await slowApp(page);
    check('not on the first visit: iOS would ask over an empty page', (await opens(page)) === 0, String(await opens(page)));
    go(); await ready(page);
    await setMode(page, 'video');
    await page.evaluate(() => window.__cam.app.set('videoRes', '720'));
    await settled(page);
    await page.locator('.zchip', { hasText: /^2$/ }).tap();
    await page.waitForTimeout(300);
    go = await slowApp(page);
    let first = await page.evaluate(() => window.__mock.asked[0]);
    check('from the second start on, with the remembered mode, size and lens', !!first && first.width === 1280 && first.height === 720 && first.fps === 30 && first.zoom === 2 && !(await page.evaluate(() => window.__cam)), JSON.stringify(first));
    await page.waitForTimeout(300);
    go(); await ready(page); await settled(page);
    check('the app takes that camera instead of asking again', (await opens(page)) === 1 && (await alive(page)) === 1 && (await size(page)) === '720x1280', (await asked(page)).join(' | '));
    check('at the remembered zoom from the first picture on', await page.evaluate(() => window.__cam.camera.zoom === 2 && window.__mock.current.st.view === 2 && !window.__mock.applied.some((c) => JSON.stringify(c).includes('zoom'))));
    go = await slowApp(page);
    await remember(page, { mode: 'photo' });
    go(); await ready(page); await settled(page);
    check('a camera asked for with other settings is let go', (await opens(page)) === 2 && (await alive(page)) === 1 && (await size(page)) === '960x1280', (await asked(page)).join(' | ') + ', running: ' + (await alive(page)));
    await slowApp(page);
    check('(asked for again)', (await alive(page)) === 1);
    await hide(page, true);
    await page.waitForTimeout(100);
    check('leaving before the app is there: camera off', (await alive(page)) === 0);
    await slowApp(page);
    const since = Date.now();
    // Meanwhile, in another window: the front camera (see T157) needs the same patience.
    const front = await open(browser);
    await front.locator('#flip').tap(); await settled(front);
    const note = () => front.evaluate(() => localStorage.getItem('cam.front.trying'));
    check('front camera at full size: a note is left', !!(await note()) && (await front.evaluate(() => window.__mock.asked.at(-1).width)) === 4032);
    const noted = Number((await note()).split(' ')[1]);
    await page.waitForTimeout(Math.max(0, 15900 - (Date.now() - since)));
    check('an app that never comes: camera off', (await alive(page)) === 0);
    await front.waitForFunction(() => !localStorage.getItem('cam.front.trying'), null, { timeout: 20000 });
    const ran = await front.evaluate((t) => Date.now() - t, noted);
    check('front camera: the note is gone once it has run for a while', ran > 14000, ran + ' ms');
    await page.unroute('**/assets/app-*.js');
    await page.context().addInitScript(() => { if (localStorage.getItem('test.deny')) window.__mock.failVideo = { name: 'NotAllowedError' }; });
    await page.evaluate(() => localStorage.setItem('test.deny', '1'));
    await page.goto(BASE + '/app/index.html');
    await page.waitForFunction(() => !document.getElementById('start').hidden);
    check('refused: said at once, not asked a second time', (await page.locator('#startmsg').textContent()).startsWith('Camera access is blocked') && (await page.evaluate(() => window.__mock.gum.length)) === 1, String(await page.evaluate(() => window.__mock.gum.length)));
    await slowApp(page);
    check('and not asked for early the next time', (await page.evaluate(() => window.__mock.gum.length)) === 0);
    await page.context().close();

    console.log('T157 a front camera that takes the page down at full size (WebKit bug 321307)');
    const lastWidth = (p) => p.evaluate(() => window.__mock.asked.at(-1).width);
    await front.locator('#flip').tap(); await settled(front);
    await front.locator('#flip').tap(); await settled(front);
    check('a new note with every start', !!(await note()));
    await front.locator('#flip').tap(); await settled(front);
    check('switching away removes it', (await note()) === null);
    await front.locator('#flip').tap(); await settled(front);
    await setMode(front, 'video');
    check('no note for video', (await note()) === null);
    await setMode(front, 'photo');
    await front.evaluate(() => localStorage.setItem('cam.front.trying', '123 ' + (Date.now() - 120000)));
    await front.reload(); await ready(front);
    check('an old note means nothing', (await lastWidth(front)) === 4032 && (await front.evaluate(() => localStorage.getItem('cam.front.risky'))) === null, String(await lastWidth(front)));
    await front.waitForTimeout(1500);
    const cdp = await front.context().newCDPSession(front);
    cdp.send('Page.crash').catch(() => {});
    await front.waitForEvent('crash', { timeout: 10000 });
    const back = await front.context().newPage();
    await back.goto(BASE + '/app/index.html'); await ready(back);
    check('the page crashed: the front camera comes back smaller, from the first request on', (await back.evaluate(() => window.__cam.camera.front && window.__mock.asked.every((a) => a.width === 2560 && a.height === 1920))), (await asked(back)).join(' | '));
    await back.reload(); await ready(back);
    check('and stays smaller', (await lastWidth(back)) === 2560);
    await back.locator('#flip').tap(); await settled(back);
    check('the rear camera is not affected', (await lastWidth(back)) === 4032);
    await back.evaluate(() => localStorage.setItem('cam.front.risky', 'some older browser'));
    await back.locator('#flip').tap(); await settled(back);
    check('a new iOS version gets another try', (await lastWidth(back)) === 4032);
    await back.context().close();
  });

  await part('T156', async () => {
    console.log('T156 a camera that does not answer');
    page = await open(browser);
    before = await opens(page);
    await mock(page, { hang: 1 });
    await page.locator('#flip').tap();
    await page.waitForTimeout(400);
    check('the last picture stays while it is waiting', await page.locator('#freeze').isVisible());
    await page.waitForFunction(() => !document.getElementById('start').hidden, null, { timeout: 12000 });
    check('after a while the app says so, without a frozen picture', (await page.locator('#startmsg').textContent()).includes('has not answered') && !(await page.locator('#freeze').isVisible()));
    check('and nothing is blocked', await page.evaluate(() => window.__cam.camera.queued === 0 && !window.__cam.camera.opening));
    await page.evaluate(() => window.__mock.answer());
    await settled(page);
    check('allowed late: that camera is used, nothing is asked twice', (await opens(page)) === before + 1 && (await alive(page)) === 1 && (await page.evaluate(() => document.getElementById('start').hidden && window.__cam.camera.front && document.getElementById('v').videoWidth > 0)), (await asked(page)).join(' | '));
    await mock(page, { hang: 1 });
    await page.locator('#flip').tap();
    await page.waitForFunction(() => !document.getElementById('start').hidden, null, { timeout: 12000 });
    await page.locator('#startbtn').tap();
    await settled(page);
    check('"try again" opens it', await page.evaluate(() => document.getElementById('start').hidden && !window.__cam.camera.front));
    await page.evaluate(() => window.__mock.answer());
    await page.waitForTimeout(200);
    check('the first request answers after that: its camera is let go', (await alive(page)) === 1 && (await page.evaluate(() => window.__cam.camera.live)), 'running: ' + (await alive(page)));
    await mock(page, { hang: 1 });
    await page.locator('#flip').tap();
    await page.waitForTimeout(200);
    await hide(page, true);
    await page.evaluate(() => window.__mock.answer());
    await page.waitForTimeout(400);
    check('answered after the app was left: camera off', (await alive(page)) === 0);
    await hide(page, false); await settled(page);
    await mock(page, { hang: 1 });
    await page.locator('#flip').tap();
    await page.waitForFunction(() => !document.getElementById('start').hidden, null, { timeout: 12000 });
    await page.evaluate(() => window.__mock.answer({ name: 'NotAllowedError' }));
    await page.waitForFunction(() => document.getElementById('startmsg').textContent.startsWith('Camera access is blocked'), null, { timeout: 3000 });
    check('refused late: said so', true);
    await mock(page, { bornMuted: true });
    await page.locator('#startbtn').tap();
    await page.waitForFunction(() => window.__cam.camera.live && !window.__cam.camera.queued);
    await page.waitForTimeout(400);
    const hint = () => page.evaluate(() => (document.getElementById('hint').hidden ? '' : document.getElementById('hint').textContent));
    check('something else holds the camera: the viewfinder says what it is waiting for', (await hint()).startsWith('Waiting for the camera'), await hint());
    await page.evaluate(() => { window.__mock.bornMuted = false; window.__mock.mute(false); });
    await page.waitForTimeout(100);
    check('and stops saying so when the pictures come', (await hint()) === '', await hint());
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });

  await part('T158', async () => {
    console.log('T158 white balance lock');
    page = await open(browser);
    await page.evaluate(() => { window.__cam.app.set('wbLock', true); window.__mock.openMs = 100; });
    await page.locator('#flip').tap(); await settled(page);
    const wb = () => page.evaluate(() => window.__mock.current.st.wb);
    const early = await wb();
    await page.waitForTimeout(1500);
    check('locked a moment after the start, not on the first picture', early === 'continuous' && (await wb()) === 'manual', early + ', then ' + (await wb()));
    await page.context().close();
  });

  await part('T159', async () => {
    console.log('T159 zooming with the fingers');
    page = await open(browser);
    await mock(page, { zoomMs: 120 });
    const finger = (type, id, x) => page.evaluate(([type, id, x]) => document.getElementById('finder').dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: 300, bubbles: true })), [type, id, x]);
    const scale = () => page.evaluate(() => Number((/ ?scale\(([\d.]+)\)/.exec(document.getElementById('v').style.transform) || [0, 1])[1]));
    // Two fingers move apart for a good second. What the screen shows = zoom of the picture x scale of the viewfinder.
    const run = await page.evaluate(async () => {
      const box = document.getElementById('finder');
      const m = window.__mock;
      const cam = window.__cam.camera;
      const v = document.getElementById('v');
      const at = (type, id, x) => box.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: 300, bubbles: true }));
      m.applied.length = 0; m.mostInFlight = 0;
      at('pointerdown', 1, 60); at('pointerdown', 2, 160);
      const shown = [];
      for (let i = 1; i <= 60; i++) {
        at('pointermove', 2, 160 + i * 3);
        await new Promise((r) => setTimeout(r, 20));
        const s = Number((/ ?scale\(([\d.]+)\)/.exec(v.style.transform) || [0, 1])[1]);
        shown.push((m.current.st.view * s) / cam.zoom);
      }
      const during = m.applied.length;
      at('pointerup', 2, 340); at('pointerup', 1, 60);
      return { during, most: m.mostInFlight, behind: Math.min(...shown), ahead: Math.max(...shown), want: cam.zoom };
    });
    check('one request at a time, far fewer than finger movements', run.most === 1 && run.during >= 2 && run.during <= 20, JSON.stringify(run));
    check('the viewfinder never falls behind the fingers', run.behind > 0.98, JSON.stringify(run));
    await page.waitForTimeout(700);
    const last = await page.evaluate(() => ({ view: window.__mock.current.st.view, zoom: window.__cam.camera.zoom, saved: window.__cam.state.zoom, zooming: window.__cam.camera.zooming }));
    check('ends with the last value, shown by the camera alone', Math.abs(last.view - run.want) < 1e-6 && last.saved === last.zoom && !last.zooming && (await scale()) === 1, JSON.stringify(last) + ' scale ' + (await scale()));

    await page.locator('.zchip', { hasText: /^1$/ }).tap();
    await page.waitForFunction(() => window.__mock.current.st.view === 1 && !window.__cam.camera.zooming);
    await mock(page, { zoomMs: 1500 });
    await finger('pointerdown', 1, 60); await finger('pointerdown', 2, 160); await finger('pointermove', 2, 260);
    check('two fingers to 2x: on the screen at once', (await scale()) === 2 && (await page.evaluate(() => window.__mock.current.st.view)) === 1, String(await scale()));
    await page.evaluate(() => { const b = document.getElementById('shutter'); const o = { pointerId: 9, bubbles: true }; b.dispatchEvent(new PointerEvent('pointerdown', o)); b.dispatchEvent(new PointerEvent('pointerup', o)); });
    await waitCount(page, 1); await waitIdle(page);
    let [pic] = await records(page);
    check('a photo in that moment has the part that was seen', pic.w === 480 && pic.h === 640, pic.w + 'x' + pic.h);
    await finger('pointerup', 2, 260); await finger('pointerup', 1, 60);
    await page.waitForFunction(() => window.__mock.current.st.view === 2 && !window.__cam.camera.zooming, null, { timeout: 6000 });
    await shutter(page); await waitCount(page, 2); await waitIdle(page);
    [pic] = await records(page);
    check('and all pixels once the camera has caught up', pic.w === 960 && pic.h === 1280 && (await scale()) === 1, pic.w + 'x' + pic.h);

    await mock(page, { zoomMs: 15 });
    await page.evaluate(() => { window.__mock.rearCaps.zoom.max = 2.5; }); // from now on the camera refuses more than that
    await page.locator('.zchip', { hasText: /^5$/ }).tap();
    await page.waitForTimeout(150);
    await page.waitForFunction(() => window.__cam.camera.zoom === 2, null, { timeout: 3000 }).catch(() => {});
    check('refused: the controls say what the camera really shows', (await page.evaluate(() => window.__cam.state.zoom === 2 && window.__mock.current.st.view === 2)) && (await page.locator('.zchip.on').textContent()).startsWith('2') && (await scale()) === 1, await page.locator('.zchip.on').textContent());
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });

  await part('T160', async () => {
    console.log('T160 battery: the screen lock and a camera that nobody needs');
    page = await open(browser, {
      init: () => {
        window.__locks = new Set();
        const request = async () => {
          const l = { released: false, release: async () => { l.released = true; window.__locks.delete(l); } };
          window.__locks.add(l);
          return l;
        };
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
      },
    });
    /** Let time pass for the app: so many seconds without a touch (and with a sheet open). */
    const later = (seconds) => page.evaluate((ms) => { const { use, checkUse } = window.__cam; checkUse(); use.touched -= ms; if (use.covered) use.covered -= ms; checkUse(); }, seconds * 1000);
    const locks = () => page.evaluate(() => window.__locks.size);
    const hint = () => page.evaluate(() => (document.getElementById('hint').hidden ? '' : document.getElementById('hint').textContent));
    /** The phone is tilted: does the level react? */
    const level = () => page.evaluate(() => { const l = document.getElementById('level'); l.hidden = true; window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 90, gamma: 10 })); return !l.hidden; });
    const off = () => page.waitForFunction(() => !window.__cam.camera.live && !window.__cam.camera.queued, null, { timeout: 3000 }).then(() => true, () => false);
    check('the screen stays on while the app is in use', (await locks()) === 1, String(await locks()));
    await page.evaluate(() => window.__cam.app.setLevel(true));
    check('the level follows the phone', await level());
    await later(121);
    check('two minutes without a touch: the phone may lock itself, the camera still runs', (await locks()) === 0 && (await alive(page)) === 1, 'locks ' + (await locks()));
    await page.locator('#finder').tap({ position: { x: 150, y: 250 } });
    await page.waitForTimeout(50);
    check('a touch keeps the screen on again', (await locks()) === 1);
    await later(301);
    check('five minutes: the camera rests', (await off()) && (await alive(page)) === 0);
    check('and the viewfinder says so, over the last picture', (await hint()).startsWith('Paused') && (await page.locator('#freeze').isVisible()) && (await seen(page)) > 40, await hint());
    check('the level rests as well', !(await level()));
    await page.locator('#finder').tap({ position: { x: 150, y: 250 } });
    await settled(page);
    check('and is back with it', await level());
    check('a tap brings it back', (await alive(page)) === 1 && (await hint()) === '' && (await locks()) === 1, await hint());
    await later(301); await off();
    await shutter(page); await waitCount(page, 1); await waitIdle(page);
    check('a tap on the shutter takes the photo as soon as the camera is back', (await records(page)).length === 1 && (await alive(page)) === 1);
    await settled(page);
    await later(301); await off();
    let was = await opens(page);
    await page.evaluate(() => { const { use, checkUse } = window.__cam; use.resting -= 60000; document.getElementById('modes').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true })); checkUse(); });
    await page.waitForTimeout(100);
    check('after a long rest a swipe does not start it, only a tap: iOS would ask for permission again', (await opens(page)) === was && (await hint()).startsWith('Paused'), (await opens(page)) - was + ' opened, hint: ' + (await hint()));
    await shutter(page); await waitCount(page, 2); await waitIdle(page);
    check('a tap on the shutter does, and takes the photo', (await records(page)).length === 2 && (await alive(page)) === 1);
    await settled(page);
    await setMode(page, 'video');
    await shutter(page);
    await page.waitForFunction(() => window.__cam.session && !window.__cam.busy);
    await later(301);
    await page.waitForTimeout(200);
    check('never while recording', (await page.evaluate(() => !!window.__cam.session && window.__cam.camera.live)) && (await locks()) === 1);
    await page.waitForTimeout(800);
    await shutter(page); await waitCount(page, 3); await waitIdle(page);

    await setMode(page, 'portrait');
    await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.frames > 5, null, { timeout: 20000 });
    await page.locator('#gal').tap();
    await later(15);
    check('gallery open for a moment: the camera stays ready', (await alive(page)) === 1);
    check('but not the level, which nobody can see', !(await level()));
    await later(10);
    check('longer: it rests', (await off()) && (await alive(page)) === 0);
    was = await opens(page);
    await page.evaluate(() => document.getElementById('galclose').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true })));
    check('it starts with the touch on Close, not after it', (await opens(page)) === was + 1);
    await page.locator('#galclose').tap();
    await settled(page);
    await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.frames > 5, null, { timeout: 20000 }).catch(() => {});
    check('closed: live again, with the preview of the mode', (await alive(page)) === 1 && (await page.evaluate(() => !!window.__cam.live && !document.getElementById('fx').hidden)));
    await page.locator('#gal').tap();
    await later(25); await off();
    was = await opens(page);
    await page.evaluate(() => { window.__cam.use.resting -= 60000; document.getElementById('galclose').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true })); });
    const early = (await opens(page)) - was;
    await page.locator('#galclose').tap();
    await settled(page);
    check('after more than a minute only the finished tap does', early === 0 && (await opens(page)) === was + 1, early + ', then ' + ((await opens(page)) - was));
    await page.locator('#gal').tap();
    await page.waitForTimeout(200);
    await page.locator('#galclose').tap();
    await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.frames > 5, null, { timeout: 20000 }).catch(() => {});
    check('the preview also comes back after a short look', await page.evaluate(() => !!window.__cam.live && window.__cam.camera.live));
    await mock(page, { openMs: 900, tuneMs: 900 });
    await tapMode(page, 'video');
    await page.waitForTimeout(150);
    shown = await page.locator('#freeze').isVisible();
    light = await seen(page);
    check('leaving Portrait: the last picture of the effect, not black', light > 40 && shown, light + ', frozen: ' + shown);
    await settled(page);
    await mock(page, { openMs: 0, tuneMs: 0 });
    await page.evaluate(() => document.querySelector('.ctl[data-id="settings"]')?.click());
    await page.waitForFunction(() => !document.getElementById('settings').hidden);
    await later(30);
    check('settings: the camera runs on for a while, Diagnostics describe it', (await alive(page)) === 1);
    await later(35);
    check('then it rests', (await off()) && (await alive(page)) === 0);
    await page.locator('#setclose').tap();
    await settled(page);
    check('and is back when they close', (await alive(page)) === 1);
    await hide(page, true);
    await page.waitForFunction(() => !window.__cam.camera.live);
    await hide(page, false);
    await settled(page);
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });

  await part('T161', async () => {
    console.log('T161 experimental system photos: turned by the way the phone is held, and failures');
    page = await open(browser, {
      init: () => {
        window.__sys = { white: false, fail: false, calls: 0, angle: 90 };
        Object.defineProperty(screen.orientation, 'angle', { configurable: true, get: () => window.__sys.angle });
        const ask = navigator.mediaDevices.getUserMedia;
        navigator.mediaDevices.getUserMedia = (c) => { window.__sys.running = window.__mock.tracks.filter((t) => t.track.readyState === 'live').length; return ask(c); };
        window.ImageCapture = class {
          async takePhoto() {
            window.__sys.calls++;
            if (window.__sys.fail) throw new Error('Internal error');
            const src = window.__mock.current.canvas;
            const c = document.createElement('canvas'); // a camera whose photos lie on their side
            c.width = src.height; c.height = src.width;
            const x = c.getContext('2d');
            x.translate(c.width / 2, c.height / 2); x.rotate(Math.PI / 2);
            x.drawImage(src, -src.width / 2, -src.height / 2);
            if (window.__sys.white) { x.fillStyle = '#fff'; x.fillRect(-9999, -9999, 19998, 19998); } // nothing to compare
            return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
          }
        };
      },
    });
    await page.evaluate(() => window.__cam.app.set('sysStill', true));
    let have = 0;
    const photo = async () => { await shutter(page); await waitCount(page, ++have); await waitIdle(page); await settled(page); const [r] = await records(page); return (await samples(page, r.id, [MARK.red])).px[0]; };
    const isWhite = (px) => px.every((v) => v > 240);
    check('(a photo that can be compared is turned upright)', color.isRed(await photo()));
    await page.evaluate(() => { window.__sys.white = true; });
    check('one that cannot is turned like the last one held this way', isWhite(await photo()));
    await page.evaluate(() => { window.__sys.angle = 270; });
    check('held the other way round that would be upside down: the live picture is used', !isWhite(await photo()));
    await page.evaluate(() => { window.__sys.white = false; window.__sys.fail = true; });
    was = await opens(page);
    check('a system photo that fails: the live picture is used', color.isRed(await photo()));
    await page.waitForFunction((n) => window.__mock.asked.filter((a) => a.how === 'open').length > n, was, { timeout: 5000 }).catch(() => {});
    await settled(page);
    check('and the camera is opened again, after the old one was stopped', (await opens(page)) === was + 1 && (await page.evaluate(() => window.__sys.running)) === 0 && (await alive(page)) === 1, (await opens(page)) - was + ' opened, running then: ' + (await page.evaluate(() => window.__sys.running)));
    await photo(); await page.waitForTimeout(300); await settled(page);
    const calls = await page.evaluate(() => window.__sys.calls);
    await photo();
    check('after two failures it is not tried with every photo', (await page.evaluate(() => window.__sys.calls)) === calls && (await alive(page)) === 1);
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });
  await part('T165', async () => {
    console.log('T165 the shutter is tapped before the camera is ready');
    page = await open(browser, {
      init: () => {
        // A camera that starts dark and needs 0.45 s to find its exposure.
        const ask = navigator.mediaDevices.getUserMedia;
        let since = 0;
        navigator.mediaDevices.getUserMedia = (c) => { since = performance.now() + window.__mock.openMs; return ask(c); };
        Object.defineProperty(window.__mock, 'dim', { get: () => Math.min(1, 0.25 + Math.max(0, performance.now() - since) / 600) });
        // How often the app looks at the brightness: nothing else is drawn into 24 x 24 pixels.
        window.__looks = 0;
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...a) { if (this.canvas.width === 24) window.__looks++; return draw.apply(this, a); };
      },
    });
    await page.evaluate(() => { window.__cam.state.enhance = false; }); // the photo is one frame: that of its moment
    const looks = () => page.evaluate(() => { const n = window.__looks; window.__looks = 0; return n; });
    const grey = () => page.evaluate(() => document.body.classList.contains('tapped'));
    const have = () => page.evaluate(() => window.__cam.store.count());
    await setMode(page, 'video');
    await setMode(page, 'photo');
    await looks();

    await mock(page, { openMs: 500 });
    await page.locator('#flip').tap();
    await shutter(page);
    const seenTap = (await grey()) && (await have()) === 0;
    await waitCount(page, 1); await waitIdle(page);
    let [pic] = await records(page);
    const white = (await samples(page, pic.id, [MARK.white])).px[0];
    let n = await looks();
    check('a newly opened camera: the photo waits until it has found its exposure', color.isWhite(white) && n >= 3, white + ', looked ' + n + ' times');
    check('but not long, and the button shows that the tap has arrived', n <= 9 && seenTap && !(await grey()), n + ', grey: ' + seenTap);

    await page.locator('#flip').tap();
    await shutter(page);
    await page.locator('#flip').tap();
    await settled(page);
    await page.waitForTimeout(900);
    check('flipped after the tap: no photo of the other camera', (await have()) === 1 && !(await grey()), String(await have()));
    await page.locator('#flip').tap();
    await shutter(page);
    await tapMode(page, 'portrait');
    await settled(page);
    await page.waitForTimeout(900);
    check('another mode after the tap: no photo either', (await have()) === 1 && !(await grey()), String(await have()));

    await setMode(page, 'video');
    await mock(page, { tuneMs: 700 });
    await looks();
    await tapMode(page, 'photo');
    await shutter(page);
    await waitCount(page, 2); await waitIdle(page);
    n = await looks();
    [pic] = await records(page);
    check('the running camera was only changed: the photo is taken at once, at full size', n === 0 && pic.w === 960 && pic.h === 1280, n + ' looks, ' + pic.w + 'x' + pic.h);

    await tapMode(page, 'video');
    await shutter(page);
    const hint = await page.evaluate(() => (document.getElementById('hint').hidden ? '' : document.getElementById('hint').textContent));
    await settled(page);
    await page.waitForTimeout(300);
    check('a tap on record that comes too early is answered, and nothing starts by itself', /Tap again/.test(hint) && !(await grey()) && (await page.evaluate(() => !window.__cam.session && !window.__cam.busy)), hint);
    await shutter(page);
    await page.waitForFunction(() => window.__cam.session && !window.__cam.busy, null, { timeout: 8000 });
    await page.waitForTimeout(900);
    await shutter(page); await waitCount(page, 3); await waitIdle(page);

    await mock(page, { tuneMs: 1500 });
    await tapMode(page, 'photo');
    await page.locator('#shutter').dispatchEvent('pointerdown', { pointerId: 9, button: 0, bubbles: true });
    await page.waitForTimeout(700);
    await page.locator('#shutter').dispatchEvent('pointerup', { pointerId: 9, button: 0, bubbles: true });
    await waitCount(page, 4); await waitIdle(page);
    const all = await records(page);
    check('a long press while the camera changes: one whole photo, no series of small ones', all.length === 4 && all[0].mode === 'photo' && all[0].w === 960 && all[0].h === 1280, JSON.stringify(all.slice(0, -3).map((r) => [r.mode, r.w, r.h])));
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  });
  await part('T166', async () => {
    console.log('T166 "Automatic" is the camera with the main lens, also where iOS answers with the ultra-wide lens alone');
    const open11 = (init) => open(browser, { init: init || (() => window.__mock.phone11()) });
    const id = (p) => p.evaluate(() => window.__cam.camera.deviceId);
    const chips = async (p) => (await p.locator('.zchip').allTextContents()).join(',');
    const gums = (p) => p.evaluate(() => window.__mock.gum.filter((c) => c.video).length);
    const again = async (p) => { await p.reload(); await ready(p); await settled(p); };
    page = await open11();
    await settled(page);
    check('first start: the main lens, which has the full photo size', (await id(page)) === 'back-wide' && (await opens(page)) === 2 && (await alive(page)) === 1, (await id(page)) + ', openings: ' + (await opens(page)) + ', running: ' + (await alive(page)));
    check('zoom buttons without .5, 1x is the main lens', (await chips(page)).startsWith('1\u00d7,2') && (await page.evaluate(() => window.__mock.current.st.zoom)) === 1, await chips(page));
    check('it stays "Automatic", without a message', await page.evaluate(() => window.__cam.state.deviceId === '' && !/lens/i.test(document.getElementById('toast').textContent)));
    await again(page);
    check('second start: opened once, the list is not asked for', (await id(page)) === 'back-wide' && (await gums(page)) === 1 && !(await page.evaluate(() => window.__mock.lists)), (await id(page)) + ', openings: ' + (await gums(page)));
    await page.locator('#flip').tap(); await settled(page);
    check('the front camera is not asked for by that id', (await page.evaluate(() => window.__cam.camera.front && !window.__mock.gum.at(-1).video.deviceId)));
    await page.locator('#flip').tap(); await settled(page);
    check('flipped twice: the same camera, one opening each', (await id(page)) === 'back-wide' && (await gums(page)) === 3, String(await gums(page)));
    await page.waitForTimeout(300); // until it is written down that the rear camera is in use again
    await page.evaluate(() => localStorage.setItem('cam.rear', 'an-old-id ' + navigator.userAgent));
    await again(page);
    check('an id that is not valid any more: found again', (await id(page)) === 'back-wide' && (await gums(page)) === 2 && (await page.evaluate(() => localStorage.getItem('cam.rear'))).startsWith('back-wide '), (await id(page)) + ', openings: ' + (await gums(page)));
    await page.evaluate(() => localStorage.setItem('cam.rear', 'back-uw an older iOS'));
    await again(page);
    check('what an older iOS version gave is not taken for true', (await id(page)) === 'back-wide', await id(page));
    await page.evaluate(() => window.__cam.app.set('deviceId', 'back-dualwide')); await settled(page);
    check('both lenses can be chosen in Settings, then with .5', (await id(page)) === 'back-dualwide' && (await chips(page)).startsWith('.5,1\u00d7,2'), (await id(page)) + ' ' + (await chips(page)));
    await page.evaluate(() => window.__cam.app.set('deviceId', 'back-uw')); await settled(page);
    check('a lens pinned in Settings stays, and has no .5', (await id(page)) === 'back-uw' && !(await chips(page)).includes('.5'), (await id(page)) + ' ' + (await chips(page)));
    await page.waitForTimeout(300);
    await again(page);
    check('also after a new start', (await id(page)) === 'back-uw' && (await gums(page)) === 1, await id(page));
    await page.evaluate(() => window.__cam.app.set('deviceId', '')); await settled(page);
    check('back to "Automatic"', (await id(page)) === 'back-wide', await id(page));
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();

    page = await open11(() => {
      window.__mock.phone11();
      window.__mock.devices = window.__mock.devices.filter((d) => d.deviceId !== 'back-dualwide');
      ['Kamera przednia', 'Tylny aparat ultraszerokok\u0105tny', 'Tylny aparat'].forEach((label, i) => (window.__mock.devices[i].label = label));
    });
    await settled(page);
    check('no camera with several lenses, other language: the main lens, no .5', (await id(page)) === 'back-wide' && (await chips(page)).startsWith('1\u00d7,2'), (await id(page)) + ' ' + (await chips(page)));
    await again(page);
    check('and opened once from then on', (await id(page)) === 'back-wide' && (await gums(page)) === 1, String(await gums(page)));
    await page.context().close();

    page = await open11(() => { window.__mock.phone11(); window.__mock.hangList = true; });
    await settled(page);
    check('a list that never comes: the camera that is there', (await id(page)) === 'back-uw' && (await alive(page)) === 1, await id(page));
    await page.context().close();

    page = await open(browser);
    check('a phone that answers with the right camera: opened once, no list', (await id(page)) === 'back-triple' && (await gums(page)) === 1 && !(await page.evaluate(() => window.__mock.lists)), (await id(page)) + ', openings: ' + (await gums(page)));
    await page.context().close();
  });

  await part('T167', async () => {
    console.log('T167 iOS ends its graphics process: the camera goes down together with WebGL');
    page = await open(browser);
    await setMode(page, 'portrait');
    await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.frames > 3, null, { timeout: 20000 });
    before = await opens(page);
    await page.evaluate(() => {
      document.getElementById('fx').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext();
      window.__mock.mute(true);
    });
    const from = Date.now();
    await page.waitForFunction((n) => window.__mock.asked.filter((a) => a.how === 'open').length > n, before, { timeout: 8000 }).catch(() => {});
    const took = Date.now() - from;
    check('the camera is opened again at once', took < 2000, took + ' ms');
    await settled(page);
    await page.waitForTimeout(3500);
    check('once, and it delivers', (await opens(page)) === before + 1 && (await page.evaluate(() => window.__cam.camera.delivers)), String((await opens(page)) - before));
    await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.frames > 3 && !document.getElementById('fx').hidden, null, { timeout: 15000 }).catch(() => {});
    check('the live blur is back as well', await page.evaluate(() => !!window.__cam.live && !document.getElementById('fx').hidden));
    const errors = page.errors.filter((e) => !/CONTEXT_LOST_WEBGL|context was lost|loseContext/i.test(e));
    check('no console errors', errors.length === 0, errors.join(' | '));
    await page.context().close();
  });
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
