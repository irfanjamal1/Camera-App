// Group 2: video (rear = camera track, front = canvas), still-while-recording, time-lapse, slo-mo.
// "node test/t2.mjs video" or "... film" (time-lapse and slo-mo) runs one half.
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, clearStore, samples, videoProbe, setMode, shutter, ctl, color, MARK, check, summary, OUT } from './h.mjs';
import fs from 'node:fs';
import { readMp4 } from '../src/mp4io.js';
const dated = async (b64) => Math.abs((await readMp4(new Blob([Buffer.from(b64, 'base64')]))).created - Date.now()) < 120000;
await startServer();
const browser = await launch();
try {
  const page = await open(browser);
  const half = process.argv[2] || '';
  let recs, p;
  // On a busy machine the tap that ends a recording can come much later than asked for, so its length is compared with the time
  // from tap to tap.
  await page.evaluate(() => { window.__taps = []; document.getElementById('shutter').addEventListener('pointerup', () => window.__taps.push(performance.now())); });
  const held = () => page.evaluate(() => (window.__taps.at(-1) - window.__taps.at(-2)) / 1000);

  if (half !== 'film') {
    console.log('T9 video, rear camera');
    await setMode(page, 'video');
    check('shutter turns red in video mode', (await page.evaluate(() => document.body.dataset.kind)) === 'video');
    check('stream requested at 1080p30', await page.evaluate(() => { const v = window.__mock.asked.at(-1); return v.width === 1920 && v.height === 1080 && v.fps === 30; }));
    check('info pill shows resolution and rate', /720p \u00b7 30|1080p \u00b7 30/.test(await page.locator('#info').textContent()), await page.locator('#info').textContent());
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    check('recording UI shown', await page.evaluate(() => document.body.classList.contains('recording') && !document.getElementById('hud').hidden));
    check('mode strip locked while recording', await page.evaluate(() => document.getElementById('modes').inert === true));
    await page.waitForTimeout(1200);
    await page.locator('#still').tap(); // photo while recording
    await page.waitForTimeout(1400);
    const hud = await page.locator('#hudtext').textContent();
    check('timer counts up', /0:0[2-4]/.test(hud), hud);
    await shutter(page);
    await waitIdle(page);
    recs = await records(page);
    const vid = recs.find((r) => r.type === 'video');
    const pic = recs.find((r) => r.type === 'image');
    check('video saved', !!vid && vid.size > 20000, JSON.stringify(vid));
    check('still taken during recording saved', !!pic && pic.w === 720 && pic.h === 1280, JSON.stringify(pic));
    p = await videoProbe(page, vid.id, [MARK.red, MARK.green]);
    check('video plays, right size, sane duration', p.w === 720 && p.h === 1280 && p.duration > 1.5 && p.duration < 6, JSON.stringify({ w: p.w, h: p.h, d: p.duration, type: p.type }));
    check('video picture is upright', color.isRed(p.px[0]) && color.isGreen(p.px[1]), JSON.stringify(p.px));
    check('video has sound', p.hasAudio === true);
    check('recording UI cleared', await page.evaluate(() => !document.body.classList.contains('recording') && document.getElementById('hud').hidden));
    check('microphone was requested without call processing', await page.evaluate(() => { const a = window.__mock.gum.find((g) => g.audio && !g.video); return a && a.audio.echoCancellation === false; }));

    console.log('T9a short clips');
    for (const ms of [800, 1500]) {
      await clearStore(page);
      await shutter(page);
      await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
      await page.waitForTimeout(ms);
      await shutter(page);
      await waitCount(page, 1); await waitIdle(page);
      p = await videoProbe(page, (await records(page))[0].id, [MARK.red]);
      check(`a clip of about ${ms} ms has its picture, and nothing after the stop`, p.w === 720 && p.h === 1280 && color.isRed(p.px[0]) && p.duration > 0.5 && p.duration < Math.max(ms / 1000 + 1, (await held()) + 0.3), JSON.stringify({ ...p, held: await held() }));
    }

    console.log('T9b resolution / frame-rate controls');
    await ctl(page, 'fps').tap();
    await page.waitForTimeout(700);
    check('fps chip cycles to 60 when the camera offers it', (await ctl(page, 'fps').textContent()) === '60', await ctl(page, 'fps').textContent());
    check('camera switched to 60', await page.evaluate(() => window.__mock.asked.at(-1).fps === 60));
    await ctl(page, 'fps').tap(); await page.waitForTimeout(500); // -> 24
    await ctl(page, 'fps').tap(); await page.waitForTimeout(500); // -> 30
    await ctl(page, 'res').tap(); await page.waitForTimeout(700);
    check('resolution chip cycles to 4K', (await ctl(page, 'res').textContent()) === '4K', await ctl(page, 'res').textContent());
    check('camera switched to 3840x2160', await page.evaluate(() => { const v = window.__mock.asked.at(-1); return v.width === 3840 && v.height === 2160; }));
    await ctl(page, 'res').tap(); await page.waitForTimeout(500); // -> 720
    await ctl(page, 'res').tap(); await page.waitForTimeout(700); // -> 1080

    console.log('T9c torch in video mode');
    await ctl(page, 'torch').tap();
    await page.waitForTimeout(300);
    check('torch on', (await page.evaluate(() => window.__mock.current.st.torch)) === true && (await ctl(page, 'torch').textContent()).includes('On'));
    await ctl(page, 'torch').tap();
    await page.waitForTimeout(300);
    check('torch off', (await page.evaluate(() => window.__mock.current.st.torch)) === false);

    console.log('T10 video, front camera (drawn to a canvas)');
    await clearStore(page);
    await page.locator('#flip').tap();
    await page.waitForFunction(() => window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening);
    await page.waitForTimeout(500);
    check('front camera cannot do 4K/60: controls fall back', (await ctl(page, 'fps').textContent()) === '30');
    check('torch disabled on the front camera', await ctl(page, 'torch').isDisabled());
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    check('an off-screen canvas is feeding the recorder', (await page.locator('canvas.offstage').count()) === 1);
    await page.waitForTimeout(2500);
    await shutter(page);
    await waitIdle(page);
    recs = await records(page);
    p = await videoProbe(page, recs[0].id, [MARK.red, [1 - MARK.red[0], MARK.red[1]]]);
    check('front video saved and plays', recs[0].type === 'video' && p.duration > 1.5 && p.w === 720 && p.h === 1280, JSON.stringify({ w: p.w, h: p.h, d: p.duration }));
    check('front video is upright and not mirrored', color.isRed(p.px[0]) && !color.isRed(p.px[1]), JSON.stringify(p.px));
    check('off-screen canvas removed afterwards', (await page.locator('canvas.offstage').count()) === 0);
    await page.evaluate(() => window.__cam.app.set('mirrorFront', true));
    await clearStore(page);
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(2000);
    await shutter(page);
    await waitIdle(page);
    recs = await records(page);
    p = await videoProbe(page, recs[0].id, [MARK.red, [1 - MARK.red[0], MARK.red[1]]]);
    check('mirrored front video when the setting is on', !color.isRed(p.px[0]) && color.isRed(p.px[1]), JSON.stringify(p.px));
    await page.evaluate(() => window.__cam.app.set('mirrorFront', false));
    const flip = async (front) => {
      await page.locator('#flip').tap();
      await page.waitForFunction((front) => window.__cam.camera.front === front && window.__cam.camera.live && !window.__cam.camera.opening, front);
      await page.waitForTimeout(500);
      return (await ctl(page, 'res').textContent()) + ' ' + (await page.evaluate(() => window.__mock.asked.at(-1).width));
    };
    await flip(false);
    await page.evaluate(() => window.__cam.app.set('videoRes', '2160'));
    await page.waitForTimeout(700);
    const seen = [await flip(true), await flip(false), await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /"videoRes"/.test(localStorage.getItem(k))))).videoRes)];
    check('4K: the front camera films in HD, the setting stays for the rear camera', seen.join() === 'HD 1920,4K 3840,2160', seen.join());
    await page.evaluate(() => window.__cam.app.set('videoRes', '1080'));
    await page.waitForTimeout(700);
  }

  if (half !== 'video') {
    console.log('T11 time-lapse');
    await clearStore(page);
    await setMode(page, 'lapse');
    check('time-lapse info shown', (await page.locator('#info').textContent()).includes('0.5s'));
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(3300);
    const lh = await page.locator('#hudtext').textContent();
    await shutter(page);
    await waitIdle(page);
    recs = await records(page);
    check('time-lapse saved as mp4', recs.length === 1 && recs[0].mode === 'lapse' && recs[0].mime === 'video/mp4', JSON.stringify(recs[0]));
    p = await videoProbe(page, recs[0].id, [MARK.red]);
    // ~3.3 s at one frame per 0.5 s = 7 or 8 frames = ~0.25 s of video
    check('3.3 s of real time became ~0.25 s of video', p.duration > 0.15 && p.duration < 0.4, 'duration ' + p.duration + ' hud ' + lh);
    check('time-lapse frame size and orientation', p.w === 720 && p.h === 1280 && color.isRed(p.px[0]), JSON.stringify({ w: p.w, h: p.h, px: p.px }));
    // keep a copy for an independent ffprobe check
    const b64 = await page.evaluate(async (id) => { const r = await window.__cam.store.get(id); const buf = new Uint8Array(await r.blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000)); return btoa(s); }, recs[0].id);
    fs.writeFileSync(OUT + '/out-lapse.mp4', Buffer.from(b64, 'base64'));
    check('the time-lapse file carries its date', await dated(b64));

    console.log('T12 slo-mo');
    await clearStore(page);
    await setMode(page, 'slomo');
    check('slo-mo asks the camera for 60 fps', await page.evaluate(() => window.__mock.asked.at(-1).fps === 60));
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(2600);
    await shutter(page);
    await waitIdle(page);
    recs = await records(page);
    p = await videoProbe(page, recs[0].id, [MARK.red]);
    check('slo-mo saved', recs.length === 1 && recs[0].mode === 'slomo' && recs[0].mime === 'video/mp4', JSON.stringify(recs[0]));
    check('2.6 s recorded plays for about twice as long', p.duration > 4.2 && p.duration < Math.max(6.6, 2 * (await held()) + 0.6), 'duration ' + p.duration + ' of ' + (await held()));
    check('slo-mo upright', color.isRed(p.px[0]), JSON.stringify(p.px));
    const b64s = await page.evaluate(async (id) => { const r = await window.__cam.store.get(id); const buf = new Uint8Array(await r.blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000)); return btoa(s); }, recs[0].id);
    fs.writeFileSync(OUT + '/out-slomo.mp4', Buffer.from(b64s, 'base64'));
    check('the slo-mo file carries its date', await dated(b64s));
    await ctl(page, 'speed').tap();
    check('speed chip switches to quarter speed', (await page.evaluate(() => window.__cam.state.slomo)) === 4);
    await clearStore(page);
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(2000);
    await shutter(page);
    await waitIdle(page);
    recs = await records(page);
    p = await videoProbe(page, recs[0].id, []);
    check('quarter speed: 2 s plays for about 8 s', p.duration > 6.3 && p.duration < Math.max(10, 4 * (await held()) + 1.2), 'duration ' + p.duration + ' of ' + (await held()));
    await ctl(page, 'speed').tap();
  }

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
