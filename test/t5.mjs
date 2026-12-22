// Group 5: QR, gallery, settings and persistence, lens picker, software zoom, experimental system
// still pipeline, permission errors, landscape layout, system-camera import, expiry, backgrounding.
import { startServer, stopServer, launch, open, ready, count, waitCount, waitIdle, records, clearStore, samples, videoProbe, setMode, shutter, ctl, color, MARK, check, summary, dump, FIX } from './h.mjs';
import fs from 'node:fs';
await startServer();
const browser = await launch();
const shareStub = () => {
  navigator.canShare = (d) => !!(d && d.files && d.files.length);
  navigator.share = async (d) => { window.__shared = d.files.map((f) => ({ name: f.name, type: f.type, size: f.size })); };
};
try {
  let page = await open(browser, { init: shareStub });

  console.log('T17 QR code');
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/qr.png'); });
  await page.locator('.zchip', { hasText: '.5' }).tap(); // whole code in view
  await page.waitForFunction(() => !document.getElementById('qr').hidden, null, { timeout: 15000 });
  check('QR banner shows the link host and path', (await page.locator('#qrtext').textContent()) === 'example.com/hello', await page.locator('#qrtext').textContent());
  check('Open button offered for http(s) links', await page.locator('#qropen').isVisible());
  let opened = null;
  await page.context().route('https://example.com/**', (route) => { opened = route.request().url(); route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }); });
  const [popup] = await Promise.all([page.context().waitForEvent('page', { timeout: 5000 }).catch(() => null), page.locator('#qropen').tap()]);
  if (popup) await popup.waitForLoadState('domcontentloaded').catch(() => {});
  check('Open launches the exact decoded URL in a new tab', !!popup && opened === 'https://example.com/hello?x=1', String(opened));
  check('the new tab gets no handle on this app and no referrer', !!popup && (await popup.evaluate(() => window.opener === null && document.referrer === '')));
  if (popup) await popup.close();
  await page.evaluate(() => { window.__mock.image = null; });
  await page.waitForFunction(() => document.getElementById('qr').hidden, null, { timeout: 8000 });
  check('banner disappears when the code leaves the frame', true);
  await page.locator('.zchip', { hasText: '1' }).first().tap();
  await page.waitForTimeout(200);

  console.log('T18 gallery and viewer');
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  await shutter(page); await waitCount(page, 2); await waitIdle(page);
  await setMode(page, 'video');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1500); await shutter(page); await waitIdle(page);
  await setMode(page, 'photo');
  await page.locator('#gal').tap();
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile').length === 3, null, { timeout: 8000 });
  check('gallery lists 3 captures', (await page.locator('#galtitle').textContent()) === 'Gallery (3)');
  check('video tile has a duration badge', /0:0[12]/.test(await page.locator('#galgrid .tile .badge').first().textContent()), await page.locator('#galgrid .tile .badge').first().textContent());
  await page.screenshot({ path: 'shot-gallery.png' });
  await page.locator('#galgrid .tile').first().tap();
  check('viewer opens with the newest item (the video)', await page.locator('#viewstage video').isVisible());
  check('viewer shows size and date', /\d+\u00d7\d+/.test(await page.locator('#viewinfo').textContent()), await page.locator('#viewinfo').textContent());
  await page.locator('#viewnext').tap();
  await page.locator('#viewstage .on img').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  check('next shows a photo', await page.locator('#viewstage .on img').isVisible());
  await page.screenshot({ path: 'shot-viewer.png' });
  // save -> share sheet with a correctly named JPEG
  await page.locator('#viewsave').tap();
  await page.waitForFunction(() => !!window.__shared, null, { timeout: 5000 });
  const shared = await page.evaluate(() => window.__shared);
  check('Save hands a named JPEG file to the share sheet', shared.length === 1 && /^IMG_\d{8}_\d{6}\.jpg$/.test(shared[0].name) && shared[0].type === 'image/jpeg' && shared[0].size > 1000, JSON.stringify(shared));
  check('asks whether to remove it from the temporary gallery', /Remove it from this temporary gallery/.test(await page.locator('#dialogmsg').textContent()));
  await page.locator('#dialogno').tap(); // Keep
  check('"Keep" leaves it in place', (await count(page)) === 3);
  await page.locator('#viewsave').tap();
  await page.waitForFunction(() => !document.getElementById('dialog').hidden);
  await page.locator('#dialogyes').tap(); // Remove
  await page.waitForFunction(() => document.getElementById('viewer').hidden, null, { timeout: 5000 });
  check('"Remove" deletes it and returns to the grid', (await count(page)) === 2 && (await page.locator('#galgrid .tile').count()) === 2);
  // delete with confirmation
  await page.locator('#galgrid .tile').nth(1).tap();
  await page.locator('#viewdel').tap();
  check('delete asks for confirmation', /Delete this photo/.test(await page.locator('#dialogmsg').textContent()));
  await page.locator('#dialogno').tap();
  check('cancel keeps it', (await count(page)) === 2);
  await page.locator('#viewdel').tap();
  await page.locator('#dialogyes').tap();
  await page.waitForFunction(() => document.getElementById('viewer').hidden);
  check('confirm deletes it', (await count(page)) === 1);
  // video save name
  await page.locator('#galgrid .tile').first().tap();
  await page.evaluate(() => { window.__shared = null; });
  await page.locator('#viewsave').tap();
  await page.waitForFunction(() => !!window.__shared);
  const sv = await page.evaluate(() => window.__shared[0]);
  check('video is shared as a named MP4', /^VID_\d{8}_\d{6}\.mp4$/.test(sv.name) && sv.type === 'video/mp4', JSON.stringify(sv));
  await page.locator('#dialogno').tap();
  await page.locator('#viewback').tap();
  await page.locator('#galclear').tap();
  await page.locator('#dialogyes').tap();
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile').length === 0);
  check('Clear all empties the gallery', (await count(page)) === 0 && /Nothing captured yet/.test(await page.locator('#galgrid').textContent()));
  await page.locator('#galclose').tap();
  check('gallery closes back to the camera', await page.locator('#gallery').isHidden());
  check('gallery button count cleared', (await page.locator('#galcount').textContent()) === '');

  console.log('T19 settings, lens picker, persistence');
  await ctl(page, 'settings').tap();
  await page.waitForFunction(() => !document.getElementById('settings').hidden && document.querySelectorAll('#setbody select option').length > 1); // the lenses are listed a moment after the sheet has opened
  await page.screenshot({ path: 'shot-settings.png', fullPage: false });
  const lensOpts = await page.locator('#setbody select option').allTextContents();
  check('lens picker lists the cameras', lensOpts.join('|') === 'Automatic|Front Camera|Back Triple Camera|Back Ultra Wide Camera|Back Camera', lensOpts.join('|'));
  await page.locator('#setbody .row', { hasText: 'Grid' }).locator('.switch').tap();
  await page.locator('#setbody .row', { hasText: 'Mirror front camera' }).locator('.switch').tap();
  await page.locator('#setbody .row', { hasText: 'JPEG quality' }).locator('button', { hasText: 'Max' }).tap();
  await page.locator('#setbody .row', { hasText: 'Time-lapse frame every' }).locator('button', { hasText: '2s' }).tap();
  await page.locator('#setbody select').selectOption('back-uw');
  await page.waitForFunction(() => window.__cam.camera.live && !window.__cam.camera.opening && window.__cam.camera.label === 'Back Ultra Wide Camera', null, { timeout: 10000 });
  check('choosing a lens opens exactly that camera', await page.evaluate(() => window.__mock.gum.at(-1).video.deviceId.exact === 'back-uw'));
  const diag = await page.locator('.diag').textContent();
  check('diagnostics describe the device', /build: 2\.\d+\.\d+/.test(diag) && /gallery store: disk/.test(diag) && /--- timings/.test(diag) && /zoom: 0\.5-10/.test(diag) && /features: recorder=true/.test(diag), diag.slice(0, 300));
  await page.locator('#setclose').tap();
  check('grid lines visible after closing settings', await page.locator('#gridlines').isVisible());
  await page.waitForTimeout(400);
  await page.reload();
  await ready(page);
  const st = await page.evaluate(() => { const s = window.__cam.state; return { grid: s.grid, mirrorFront: s.mirrorFront, jpegQ: s.jpegQ, lapse: s.lapseInterval, deviceId: s.deviceId }; });
  check('settings survive a relaunch', st.grid === true && st.mirrorFront === true && st.jpegQ === 0.98 && st.lapse === 2000 && st.deviceId === 'back-uw', JSON.stringify(st));
  check('grid still shown after relaunch', await page.locator('#gridlines').isVisible());
  // a saved lens that no longer exists must fall back to automatic
  await page.evaluate(() => { const k = 'cam.settings.v2'; const o = JSON.parse(localStorage.getItem(k)); o.deviceId = 'gone-camera'; localStorage.setItem(k, JSON.stringify(o)); });
  await page.reload();
  await ready(page);
  check('missing lens falls back to automatic', (await page.evaluate(() => window.__cam.state.deviceId)) === '' && /not available/.test(await page.locator('#toast').textContent()), await page.locator('#toast').textContent());
  // corrupt saved settings must not break startup
  await page.evaluate(() => { localStorage.setItem('cam.settings.v2', '{"mode":"<script>","zoom":"x","timer":99,"aspect":7}'); });
  await page.reload();
  await ready(page);
  const st2 = await page.evaluate(() => { const s = window.__cam.state; return [s.mode, s.zoom, s.timer, s.aspect]; });
  check('corrupt saved settings are ignored', JSON.stringify(st2) === '["photo",1,0,"4:3"]', JSON.stringify(st2));
  check('no console errors so far', page.errors.length === 0, page.errors.join(' | '));
  await page.context().close();

  console.log('T20 software zoom (browser without camera zoom)');
  page = await open(browser, { init: () => { window.__mock.noCaps = true; } });
  let chips = await page.locator('.zchip').allTextContents();
  check('chips start at 1x when the camera cannot zoom', chips.join(',') === '1\u00d7,2,3,5', chips.join(','));
  check('flash unavailable without a torch on the rear camera', await ctl(page, 'flash').isDisabled());
  await page.locator('.zchip', { hasText: '2' }).tap();
  await page.waitForTimeout(200);
  check('preview is scaled 2x', (await page.evaluate(() => document.getElementById('v').style.transform)).includes('scale(2'));
  check('no zoom constraint sent to the camera', (await page.evaluate(() => window.__mock.applied.filter((a) => JSON.stringify(a).includes('zoom')).length)) === 0);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  let recs = await records(page);
  let s = await samples(page, recs[0].id, [MARK.red]);
  check('photo is the centre crop (2x digital zoom)', recs[0].w === 480 && recs[0].h === 640 && !color.isRed(s.px[0]), recs[0].w + 'x' + recs[0].h + ' ' + JSON.stringify(s.px));
  await setMode(page, 'video');
  check('zoom hidden in video mode when only digital zoom exists', (await page.locator('.zchip').count()) === 0);
  await page.context().close();

  console.log('T21 experimental system photo pipeline');
  page = await open(browser, {
    init: () => {
      window.__sys = { rot: 0, flip: false, calls: [], fail: false, bright: 0 };
      window.ImageCapture = class {
        constructor(track) { this.track = track; }
        async takePhoto(settings) {
          window.__sys.calls.push(settings || {});
          if (window.__sys.fail) throw new Error('Internal error');
          const src = window.__mock.current.canvas;
          const { rot, flip } = window.__sys;
          const swap = rot === 90 || rot === 270;
          const c = document.createElement('canvas');
          c.width = swap ? src.height : src.width;
          c.height = swap ? src.width : src.height;
          const x = c.getContext('2d');
          x.translate(c.width / 2, c.height / 2);
          x.rotate((rot * Math.PI) / 180);
          if (flip) x.scale(-1, 1);
          x.drawImage(src, -src.width / 2, -src.height / 2);
          if (window.__sys.bright) { x.setTransform(1, 0, 0, 1, 0, 0); x.fillStyle = 'rgba(255,255,255,' + window.__sys.bright + ')'; x.fillRect(0, 0, c.width, c.height); }
          return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
        }
      };
    },
  });
  await page.evaluate(() => window.__cam.app.set('sysStill', true));
  const cases = [[0, false], [90, false], [180, false], [270, false], [0, true], [90, true], [180, true], [270, true]];
  for (const [rot, flip] of cases) {
    await clearStore(page);
    await page.evaluate(([r, f]) => { window.__sys.rot = r; window.__sys.flip = f; window.__sys.bright = 0.25; }, [rot, flip]);
    await shutter(page); await waitCount(page, 1); await waitIdle(page);
    recs = await records(page);
    s = await samples(page, recs[0].id, [MARK.red, MARK.green, MARK.white]);
    check(`system photo turned ${rot}\u00b0${flip ? ' + flipped' : ''} is saved upright`, recs[0].w === 960 && recs[0].h === 1280 && s.px[0][0] > 180 && s.px[0][1] < 140 && s.px[1][1] > 170 && s.px[1][0] < 150 && color.isWhite(s.px[2]), recs[0].w + 'x' + recs[0].h + ' ' + JSON.stringify(s.px));
  }
  check('takePhoto was asked with the flash setting', await page.evaluate(() => window.__sys.calls.every((c) => c.fillLightMode === 'off')));
  await page.evaluate(() => { window.__sys.fail = true; });
  await clearStore(page);
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  s = await samples(page, recs[0].id, [MARK.red]);
  check('falls back to the live view when the system capture fails', recs.length === 1 && color.isRed(s.px[0]));
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await page.context().close();

  console.log('T22 camera permission refused');
  page = await open(browser, { wait: false, init: () => { window.__mock.failVideo = { name: 'NotAllowedError', message: 'denied' }; } });
  await page.waitForFunction(() => !document.getElementById('start').hidden, null, { timeout: 10000 });
  check('explains how to allow the camera', /Camera access is blocked/.test(await page.locator('#startmsg').textContent()), await page.locator('#startmsg').textContent());
  await page.screenshot({ path: 'shot-denied.png' });
  await page.evaluate(() => { window.__mock.failVideo = null; });
  await page.locator('#startbtn').tap();
  await ready(page);
  check('retry button starts the camera once allowed', await page.locator('#start').isHidden());
  await page.context().close();

  console.log('T23 landscape layout');
  page = await open(browser, { viewport: { width: 844, height: 390 }, init: () => { window.__mock.portrait = false; } });
  await page.screenshot({ path: 'shot-landscape.png' });
  const geo = await page.evaluate(() => {
    const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
    return { top: r('top'), view: r('view'), finder: r('finder'), panel: r('panel'), shutter: r('shutter'), gal: r('gal'), flip: r('flip'), modes: r('modes'), W: innerWidth, H: innerHeight };
  });
  const inside = (a, b) => a.l >= b.l - 1 && a.r <= b.r + 1 && a.t >= b.t - 1 && a.b <= b.b + 1;
  const screen = { l: 0, t: 0, r: geo.W, b: geo.H };
  check('controls column | viewfinder | shutter column', geo.top.r <= geo.view.l + 1 && geo.view.r <= geo.panel.l + 1, JSON.stringify([geo.top, geo.view, geo.panel]));
  check('viewfinder is 4:3 and fits', Math.abs(geo.finder.w / geo.finder.h - 4 / 3) < 0.02 && inside(geo.finder, geo.view), JSON.stringify(geo.finder));
  check('shutter, gallery and flip all on screen', inside(geo.shutter, screen) && inside(geo.gal, screen) && inside(geo.flip, screen), JSON.stringify([geo.shutter, geo.gal, geo.flip]));
  check('buttons do not overlap', geo.gal.r <= geo.shutter.l && geo.shutter.r <= geo.flip.l, JSON.stringify([geo.gal, geo.shutter, geo.flip]));
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  check('landscape photo is 4:3 landscape', recs[0].w === 1280 && recs[0].h === 960, recs[0].w + 'x' + recs[0].h);
  await setMode(page, 'video');
  await page.screenshot({ path: 'shot-landscape-video.png' });
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(600);
  const g2 = await page.evaluate(() => { const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; }; return { still: r('still'), shutter: r('shutter'), W: innerWidth, H: innerHeight }; });
  check('photo-while-recording button on screen beside the shutter', g2.still.l >= 0 && g2.still.r <= g2.shutter.l + 1 && g2.still.r <= g2.W, JSON.stringify(g2));
  await page.screenshot({ path: 'shot-landscape-rec.png' });
  await shutter(page); await waitIdle(page);
  // rotate to portrait while running
  await page.evaluate(() => { window.__mock.portrait = true; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#flip').tap(); await page.waitForTimeout(900); await page.locator('#flip').tap();
  await page.waitForFunction(() => !window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening);
  await page.waitForTimeout(500);
  const g3 = await page.evaluate(() => { const b = document.getElementById('finder').getBoundingClientRect(); return { w: b.width, h: b.height, vw: document.getElementById('v').videoWidth, vh: document.getElementById('v').videoHeight }; });
  check('layout follows a rotation to portrait', g3.h > g3.w && g3.vh > g3.vw, JSON.stringify(g3));
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await page.context().close();

  console.log('T24 system camera import');
  page = await open(browser);
  await setMode(page, 'native');
  check('system mode keeps the preview and explains itself', /iOS camera/.test(await page.locator('#hint').textContent()), await page.locator('#hint').textContent());
  check('photo/video switch present', (await ctl(page, 'kind').textContent()) === 'Photo');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), shutter(page)]);
  check('shutter opens the system capture (file chooser) for photos', (await chooser.element().getAttribute('id')) === 'pickphoto' && (await chooser.element().getAttribute('capture')) === 'environment');
  await chooser.setFiles(FIX + '/coffee.png');
  await waitCount(page, 1); await waitIdle(page);
  recs = await records(page);
  check('imported photo stored with its real size', recs[0].mode === 'native' && recs[0].type === 'image' && recs[0].w === 600 && recs[0].h === 400 && recs[0].thumb > 500, JSON.stringify(recs[0]));
  await ctl(page, 'kind').tap();
  const [chooser2] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), shutter(page)]);
  check('video switch opens the video capture', (await chooser2.element().getAttribute('id')) === 'pickvideo');
  await chooser2.setFiles(FIX + '/clip.mp4');
  await waitCount(page, 2, 20000); await waitIdle(page);
  recs = await records(page);
  check('imported video stored with poster and duration', recs[0].type === 'video' && recs[0].mode === 'native' && recs[0].w === 640 && recs[0].h === 360 && recs[0].duration === 2 && recs[0].thumb > 300, JSON.stringify(recs[0]));
  await ctl(page, 'kind').tap();

  console.log('T25 unsaved captures expire after 24 hours');
  await page.evaluate(async () => {
    const all = await window.__cam.store.all();
    await window.__cam.store.add({ type: 'image', blob: all.find((r) => r.type === 'image').blob, thumb: null, created: Date.now() - 25 * 3600 * 1000, w: 1, h: 1, mode: 'photo' });
  });
  check('old record present before relaunch', (await count(page)) === 3);
  await page.reload();
  await ready(page);
  await page.waitForTimeout(500);
  check('record older than 24 h removed on launch, newer ones kept', (await count(page)) === 2);

  console.log('T26 going to the background while recording');
  await clearStore(page);
  await setMode(page, 'video');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1500);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction(() => !window.__cam.session && !window.__cam.camera.live, null, { timeout: 15000 });
  await waitCount(page, 1, 10000);
  recs = await records(page);
  check('recording is finished and saved', recs.length === 1 && recs[0].type === 'video' && recs[0].size > 5000, JSON.stringify(recs[0]));
  check('camera released while in the background', (await page.evaluate(() => window.__mock.current.track.readyState)) === 'ended');
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
  await ready(page);
  check('camera returns when the app is visible again', await page.evaluate(() => window.__cam.camera.live));
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
