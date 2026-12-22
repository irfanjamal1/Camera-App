// Group 6: interruptions and lifecycle (the paths iOS exercises that a desktop browser never does):
// quick background/foreground during a save, muted and ended camera streams, the system capture
// sheet owning the camera, lens picker + flip consistency, System-mode tap handling.
import { startServer, stopServer, launch, open, ready, count, waitCount, waitIdle, records, clearStore, setMode, shutter, ctl, check, summary } from './h.mjs';
await startServer();
const browser = await launch();
const hide = (page, on) => page.evaluate((on) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => on }); document.dispatchEvent(new Event('visibilitychange')); }, on);
const gums = (page) => page.evaluate(() => window.__mock.gum.filter((c) => c.video).length);
const live = (page) => page.evaluate(() => { const c = window.__cam.camera; return !!(c.live && c.track && !c.track.muted && document.getElementById('v').videoWidth > 0); });
try {
  let page = await open(browser);

  console.log('T27 away and straight back while a recording is still being saved');
  await setMode(page, 'video');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1600);
  await page.evaluate(() => {
    // A recorder that takes a while to flush, as it does with a long clip on a phone.
    const realStop = MediaRecorder.prototype.stop;
    MediaRecorder.prototype.stop = function () {
      MediaRecorder.prototype.stop = realStop;
      setTimeout(() => realStop.call(this), 900);
    };
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    // back 20 ms later: long before the recorder has flushed and the file is stored
    setTimeout(() => {
      window.__midSave = window.__cam.jobs > 0; // true = the recording was still being finished
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    }, 20);
  });
  await waitCount(page, 1, 15000);
  await page.waitForFunction(() => !window.__cam.session && !window.__cam.busy, null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  check('the return really arrived in the middle of the save', await page.evaluate(() => window.__midSave === true));
  check('the recording was saved', (await records(page))[0].type === 'video');
  check('camera is running again after the quick return (not left stopped)', await live(page));
  check('preview is on screen (no permission/start screen)', await page.evaluate(() => document.getElementById('start').hidden));

  console.log('T28 repeated background/foreground flapping');
  for (let i = 0; i < 6; i++) { await hide(page, i % 2 === 0); await page.waitForTimeout(40); }
  await hide(page, false);
  await page.waitForTimeout(2500);
  check('ends with the camera live', await live(page));
  await hide(page, true); await page.waitForTimeout(600);
  check('ends stopped when the last state is hidden', !(await page.evaluate(() => window.__cam.camera.live)));
  await hide(page, false); await ready(page);
  check('and comes back', await live(page));

  console.log('T29 stream muted by the system (call, Siri) and never returned');
  await setMode(page, 'photo');
  let before = await gums(page);
  await page.evaluate(() => window.__mock.mute(true));
  await page.waitForTimeout(1500);
  check('no reaction to a short interruption', (await gums(page)) === before);
  await page.evaluate(() => window.__mock.mute(false));
  await page.waitForTimeout(3000);
  check('stream that came back by itself is left alone', (await gums(page)) === before && (await live(page)));
  await page.evaluate(() => window.__mock.mute(true));
  await page.waitForFunction((b) => window.__mock.gum.filter((c) => c.video).length > b, before, { timeout: 8000 });
  await ready(page);
  check('camera reopened after staying muted for 3 s', (await gums(page)) === before + 1 && (await live(page)));

  console.log('T30 interruption that outlasts the reopen (backs off instead of hammering)');
  before = await gums(page);
  await page.evaluate(() => { window.__mock.bornMuted = true; window.__mock.mute(true); });
  await page.waitForTimeout(11000);
  const tries = (await gums(page)) - before;
  check('retries are spaced out (at most 2 in 11 s)', tries >= 1 && tries <= 2, 'tries ' + tries);
  await page.evaluate(() => { window.__mock.bornMuted = false; window.__mock.mute(false); });
  await page.waitForTimeout(600);
  check('recovers the moment the stream is back', await live(page));
  check('photo works after recovery', await (async () => { await clearStore(page); await shutter(page); await waitCount(page, 1); await waitIdle(page); return (await records(page))[0].type === 'image'; })());

  console.log('T31 stream ended by the system');
  before = await gums(page);
  await page.evaluate(() => window.__mock.kill());
  await page.waitForFunction((b) => window.__mock.gum.filter((c) => c.video).length > b, before, { timeout: 6000 });
  await ready(page);
  check('camera reopened after the stream ended', await live(page));

  console.log('T32 muted while recording: the recording is not thrown away');
  await clearStore(page);
  await setMode(page, 'video');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1200);
  before = await gums(page);
  await page.evaluate(() => window.__mock.mute(true));
  await page.waitForTimeout(4200);
  check('camera is not pulled out from under a running recording', (await gums(page)) === before && (await page.evaluate(() => !!window.__cam.session)));
  await page.evaluate(() => window.__mock.mute(false));
  await shutter(page); await waitCount(page, 1, 15000); await waitIdle(page);
  check('recording saved', (await records(page))[0].type === 'video');
  await page.waitForTimeout(2500);
  check('camera still healthy', await live(page));

  console.log('T33 system capture sheet owns the camera');
  await setMode(page, 'native');
  before = await gums(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), shutter(page)]);
  await page.evaluate(() => window.__mock.mute(true)); // iOS takes the camera for its own capture screen
  await page.waitForTimeout(4500);
  check('no attempt to grab the camera back while the sheet is open', (await gums(page)) === before);
  // The sheet is cancelled and iOS does not hand the stream back.
  await page.evaluate(() => document.getElementById('pickphoto').dispatchEvent(new Event('cancel')));
  await page.waitForFunction((b) => window.__mock.gum.filter((c) => c.video).length > b, before, { timeout: 6000 });
  await ready(page);
  check('camera taken back after the sheet is cancelled', await live(page));
  // Same again, but neither "change" nor "cancel" arrives: the next touch proves the sheet has gone.
  before = await gums(page);
  await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), shutter(page)]);
  await page.evaluate(() => window.__mock.mute(true));
  await page.waitForTimeout(600);
  await page.locator('#finder').tap();
  await page.waitForFunction((b) => window.__mock.gum.filter((c) => c.video).length > b, before, { timeout: 6000 });
  await ready(page);
  check('camera taken back on the first touch when no event arrives', await live(page));
  // Stream ended (not just muted) while the sheet is up.
  before = await gums(page);
  await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), shutter(page)]);
  await page.evaluate(() => window.__mock.kill());
  await page.waitForTimeout(1500);
  check('an ended stream is not reopened under the sheet either', (await gums(page)) === before);
  await page.evaluate(() => document.getElementById('pickphoto').dispatchEvent(new Event('cancel')));
  await page.waitForFunction((b) => window.__mock.gum.filter((c) => c.video).length > b, before, { timeout: 6000 });
  await ready(page);
  check('and is reopened once the sheet closes', await live(page));

  console.log('T34 System mode opens only from the click (always a user gesture)');
  let opened = 0;
  page.on('filechooser', () => opened++);
  await page.evaluate(() => { const s = document.getElementById('shutter'); s.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, bubbles: true })); s.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, bubbles: true })); });
  await page.waitForTimeout(500);
  check('pointer release alone does not open the sheet', opened === 0, 'opened ' + opened);
  await shutter(page); await page.waitForTimeout(600);
  check('a tap opens it exactly once', opened === 1, 'opened ' + opened);
  await page.evaluate(() => document.getElementById('pickphoto').dispatchEvent(new Event('cancel')));

  console.log('T35 a lens picked by name keeps the flip button meaningful');
  await setMode(page, 'photo');
  await page.evaluate(() => window.__cam.app.set('deviceId', 'front-1'));
  await page.waitForFunction(() => window.__cam.camera.front === true, null, { timeout: 8000 });
  await ready(page);
  check('state follows the chosen lens', (await page.evaluate(() => window.__cam.state.facing)) === 'user');
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.front === false, null, { timeout: 8000 });
  await ready(page);
  check('one tap on flip goes to the back camera', (await page.evaluate(() => window.__cam.state.facing + '|' + window.__cam.state.deviceId)) === 'environment|');
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.front === true, null, { timeout: 8000 });
  await ready(page);
  check('and back to the front', await page.evaluate(() => window.__cam.camera.front));
  await page.locator('#flip').tap(); await page.waitForFunction(() => window.__cam.camera.front === false); await ready(page);

  console.log('T36 preview element paused by the system resumes');
  await page.evaluate(() => document.getElementById('v').pause());
  await page.waitForTimeout(400);
  check('preview playing again', await page.evaluate(() => !document.getElementById('v').paused));

  console.log('T37 hints and trays do not overlap');
  await setMode(page, 'night');
  const hintBox = await page.locator('#hint').boundingBox();
  const finderBox = await page.locator('#finder').boundingBox();
  check('mode hint sits in the lower part of the viewfinder', !!hintBox && hintBox.y > finderBox.y + finderBox.height * 0.6 && hintBox.y + hintBox.height < finderBox.y + finderBox.height, JSON.stringify(hintBox));
  await setMode(page, 'portrait');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 20000 });
  await page.waitForFunction(() => /nothing is blurred/.test(document.getElementById('hint').textContent) && !document.getElementById('hint').hidden, null, { timeout: 15000 });
  await ctl(page, 'depth').tap();
  await page.waitForTimeout(200);
  check('hint hidden while the depth tray is open', !(await page.locator('#hint').isVisible()) && (await page.locator('#tray').isVisible()));
  await page.locator('#finder').tap({ position: { x: 40, y: 40 } });
  await page.waitForTimeout(200);
  check('hint back when the tray closes', await page.locator('#hint').isVisible());

  await page.screenshot({ path: 'shot-portrait-hint.png' });

  console.log('T38 front-camera recorder that produces nothing falls back to the camera stream');
  const camLog = [];
  page.on('console', (m) => { if (m.text().includes('[cam]')) camLog.push(m.text()); });
  await setMode(page, 'video');
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.front === true, null, { timeout: 8000 });
  await ready(page);
  await clearStore(page);
  await page.evaluate(() => {
    // The app's own recording canvas yields a stream that never carries a frame.
    const real = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (fps) {
      if (this.classList.contains('offstage')) {
        window.__deadFeed = (window.__deadFeed || 0) + 1;
        return real.call(document.createElement('canvas'), fps);
      }
      return real.call(this, fps);
    };
  });
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session);
  await page.waitForTimeout(3000);
  check('no fallback while it may still just be starting (3 s)', !camLog.some((l) => /stalled/.test(l)) && (await page.evaluate(() => window.__deadFeed)) === 1);
  await page.waitForTimeout(5200);
  check('fallback after 6 s without data', camLog.some((l) => /stalled; falling back/.test(l)), camLog.slice(-4).join(' || '));
  check('user is told the start was lost', /restarted/.test(await page.locator('#toast').textContent()));
  check('timer restarted with the new recording', /^0:0[0-3]$/.test(await page.locator('#hudtext').textContent()), await page.locator('#hudtext').textContent());
  await shutter(page); await waitCount(page, 1, 15000); await waitIdle(page);
  const fb = (await records(page))[0];
  check('the fallback recording is saved and not empty', fb.type === 'video' && fb.size > 5000 && fb.duration <= 4, JSON.stringify(fb));
  await page.locator('#flip').tap(); await page.waitForFunction(() => window.__cam.camera.front === false); await ready(page);

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
  await page.context().close();

  console.log('T39 a downloaded component that was altered is refused');
  page = await open(browser);
  await page.route('**/vendor/models/selfie_segmentation.tflite', async (route) => {
    const res = await route.fetch();
    const body = Buffer.from(await res.body());
    body[body.length - 100] ^= 0x01; // a single flipped bit
    await route.fulfill({ response: res, body });
  });
  await setMode(page, 'portrait');
  await page.waitForFunction(() => /could not load/.test(document.getElementById('hint').textContent), null, { timeout: 20000 });
  check('portrait engine refuses the altered model', /did not match its checksum/.test(await page.locator('#hint').textContent()), await page.locator('#hint').textContent());
  check('no effect canvas is shown', await page.evaluate(() => document.getElementById('fx').hidden));
  await setMode(page, 'photo');
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  check('the rest of the app keeps working', (await records(page))[0].type === 'image');
  await page.unroute('**/vendor/models/selfie_segmentation.tflite');
  await setMode(page, 'portrait');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 20000 });
  check('and it loads once the genuine file is served', true);
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
