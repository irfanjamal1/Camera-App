// Group 17: recordings. The MP4 writer and encoder, tidy files, starting and cancelling, leaving the app, front camera.
// "node test/t17.mjs files" or "... app" runs one half.
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, videoProbe, setMode, shutter, color, MARK, check, summary } from './h.mjs';
import { passthroughAudio } from '../src/mp4io.js';
const half = process.argv[2] || '';
await startServer();
const browser = await launch();
/** Runs a function in the page with the test material (clips.js) as its first argument. */
const lab = (page, fn, arg) => page.evaluate(`(async () => (${fn})(await import('/app/test/clips.js'), ${JSON.stringify(arg ?? null)}))()`);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

async function files() {
  const page = await open(browser);

  console.log('V1 the encoder behind time-lapse and slo-mo');
  const made = Date.UTC(2026, 4, 6, 7, 8, 9);
  let r = await lab(page, async (T, created) => {
    const c = await T.clip(70, { created, at: (i) => i / 30 + (i >= 40 ? 0.5 : 0) });
    return { ...c, blob: 0, ...(await T.look(c.blob)), shown: await T.seen(c.blob, [0.01, 0.51, 1.31, 1.6, 1.85, 2.81]) };
  }, made);
  check('every picture is in the file at its own time', r.pictures === 70 && r.times.every((t, i) => near(t, i / 30 + (i >= 40 ? 0.5 : 0), 0.0001)), r.pictures + ' ' + r.times.slice(38, 42));
  check('the player shows the right picture at the right time', String(r.shown.n) === '0,15,39,39,40,69', JSON.stringify(r.shown));
  check('the length is right, in the file and for the gallery', near(r.shown.duration, 2.8333, 0.001) && near(r.duration, 2.8333, 0.001), r.shown.duration + ' ' + r.duration);
  check('the file carries the date of the recording', r.created === made, r.created);
  check('a key frame at least every two seconds', r.keys[0] === 0 && r.keys.length === 2 && r.times[r.keys[1]] <= 2.01, String(r.keys));

  console.log('V2 the encoder is taken away half way');
  r = await lab(page, async (T) => {
    T.badEncoders();
    let gone = 0;
    T.fault.dies = (no, picture) => picture === 30 && !gone++;
    const c = await T.clip(80, { before: async (i, e) => { while (i === 29 && e.backlog) await T.sleep(5); } }); // what waits in it is lost
    T.goodEncoder();
    return { ...c, blob: 0, ...(await T.look(c.blob)), shown: await T.seen(c.blob, [0.01, 0.71, 2.01, 2.64]) };
  });
  check('a new encoder goes on, at most three pictures are missing', r.written >= 77 && r.written < 80, r.written + ' of ' + r.handed);
  check('the pictures after the loss are there, at their own times', String(r.shown.n) === '0,21,60,79', JSON.stringify(r.shown));
  r = await lab(page, async (T) => {
    T.badEncoders();
    T.fault.dies = (no) => no > 1;
    let error = '';
    let at = 0;
    const e = await T.clip(60, { gap: 10, before: (i) => { at = i; if (i === 20) T.fault.dies = () => true; } }).catch((x) => { error = x.message; });
    T.goodEncoder();
    return { error, at, tries: T.made.length, clip: !!e };
  });
  check('an encoder that never comes back is given up after a few tries', /lost/.test(r.error) && r.at < 30 && r.tries <= 7, JSON.stringify(r));

  console.log('V3 an encoder that takes pictures and never answers (Safari)');
  await page.evaluate(() => localStorage.removeItem('cam.h264'));
  await page.reload();
  r = await lab(page, async (T) => {
    T.asSafari();
    T.badEncoders();
    T.fault.silent = (codec) => !codec.startsWith('avc1.42');
    const t0 = performance.now();
    const a = await T.clip(12);
    const first = performance.now() - t0;
    const tests = T.made.length;
    const b = await T.clip(12);
    T.goodEncoder();
    return { codecs: [a.codec, b.codec], written: [a.written, b.written], first, tests, made: T.made.slice(), memo: JSON.parse(localStorage.getItem('cam.h264')) };
  });
  check('the self test finds out and the simple profile is used', r.codecs.every((c) => c.startsWith('avc1.42')) && String(r.written) === '12,12', JSON.stringify(r));
  check('it is asked only once', r.made.filter((m) => !m.startsWith('avc1.42')).length === 1 && r.memo.high === false, r.made.join(', '));
  await page.reload();
  r = await lab(page, async (T) => {
    T.badEncoders();
    await T.clip(3);
    const kept = T.made.slice();
    localStorage.setItem('cam.h264', JSON.stringify({ ...JSON.parse(localStorage.getItem('cam.h264')), ua: 'an older version' }));
    T.goodEncoder();
    return { kept };
  });
  check('the answer is remembered for the next start', r.kept.length === 1 && r.kept[0].startsWith('avc1.42'), r.kept.join(', '));
  await page.reload();
  r = await lab(page, async (T) => {
    T.badEncoders();
    const c = await T.clip(3);
    T.goodEncoder();
    return { codec: c.codec, made: T.made.slice(), memo: JSON.parse(localStorage.getItem('cam.h264')) };
  });
  check('another version of the browser is asked again', r.made.length === 2 && r.codec.startsWith('avc1.64') && r.memo.high === true, JSON.stringify(r));
  r = await lab(page, async (T) => {
    T.badEncoders();
    T.fault.silent = (codec) => !codec.startsWith('avc1.42'); // it passed the test, but not today
    const c = await T.clip(90, { gap: 50 });
    T.goodEncoder();
    return { codec: c.codec, written: c.written, shown: await T.seen(c.blob, [0.01, c.duration - 0.02]), memo: JSON.parse(localStorage.getItem('cam.h264')) };
  });
  check('falling silent later is noticed too, the recording goes on', r.codec.startsWith('avc1.42') && r.written > 25 && r.shown.n[1] === 89 && r.memo.high === false, JSON.stringify(r));

  console.log('V4 bit rate and colour label (Safari)');
  await page.evaluate(() => localStorage.removeItem('cam.h264'));
  await page.reload();
  r = await lab(page, async (T) => {
    T.asSafari();
    const real = await T.clip(5);
    const colour = (await T.look(real.blob)).colour;
    T.stingyEncoder(0.55);
    const c = await T.clip(600, { bitrate: 4e6 });
    T.goodEncoder();
    return { colour, bits: (c.blob.size * 8) / c.duration, asked: T.made.map((m) => +m.split(' ')[1]) };
  });
  check('an encoder that saves on bits is asked for more', near(r.bits, 4e6, 0.3e6), Math.round(r.bits / 1e5) / 10 + ' Mbps, asked for ' + r.asked.slice(1).map((b) => (b / 1e6).toFixed(1)));
  check('but never for more than about twice as much', Math.max(...r.asked) <= 8.5e6, String(Math.max(...r.asked)));
  check('the colours are labelled as what is in the file: BT.709, video range', r.colour === '110,99,108,120,0,1,0,1,0,1,0', r.colour);

  console.log('V5 a finished recording gets a new header');
  r = await lab(page, async (T, created) => {
    const { tidied } = await import('/app/src/tidy.js');
    T.asSafari(false); // there the sound is moved by 44 ms on purpose
    const raw = await T.turned(await T.recorded(3));
    const t = await tidied(raw, { created, seconds: 3 });
    const times = [0.02, 1, 2, 2.6];
    const refused = {
      'not a video': new Blob(['this is no video at all, whatever its label says'], { type: 'video/mp4' }),
      'cut off in the header': new Blob([await raw.slice(0, 300).arrayBuffer()], { type: 'video/mp4' }),
      'it would play ten times as long': await T.patched(raw, 'mdhd', (u, d, at) => d.setUint32(at + (u[at] ? 20 : 12), d.getUint32(at + (u[at] ? 20 : 12)) / 10)),
      'the disk does not answer': Object.assign(new Blob([raw], { type: 'video/mp4' }), { slice: () => ({ arrayBuffer: () => new Promise(() => {}) }) }),
    };
    const kept = {};
    await Promise.all(Object.entries(refused).map(async ([why, blob]) => (kept[why] = (await tidied(blob, { created, seconds: 3 })).blob === blob)));
    const address = URL.createObjectURL;
    URL.createObjectURL = () => address.call(URL, refused['not a video']); // what the player gets is no video
    kept['the player does not take it'] = (await tidied(raw, { created, seconds: 3 })).blob === raw;
    URL.createObjectURL = address;
    kept['a part of it is missing'] = (await tidied(raw, { created, seconds: 30 })).blob === raw;
    return { new: t.blob !== raw, bytes: t.blob.size - raw.size, duration: t.duration, raw: await T.look(raw), out: await T.look(t.blob), shown: await T.seen(t.blob, times, 90), kept };
  }, made);
  const { raw, out } = r;
  check('the index comes first, in one piece', r.new && raw.fragmented && !out.fragmented && r.bytes > 500 && r.bytes < 20000, JSON.stringify([r.new, raw.fragmented, out.fragmented, r.bytes]));
  check('every picture and all of the sound are still there, untouched', raw.pictures > 30 && raw.sound > 20 && out.picturesHash === raw.picturesHash && out.soundHash === raw.soundHash && out.sound === raw.sound, [raw.pictures, out.pictures, raw.sound, out.sound].join());
  check('the player knows the length, and so does the gallery', near(r.shown.duration, 3, 0.25) && near(r.duration, r.shown.duration, 0.1), r.shown.duration + ' ' + r.duration);
  const moved = (a, b) => Math.max(...a.map((t, i) => Math.abs(t - b[i]))) * 1000;
  const shift = [moved(out.times, raw.times), moved(out.soundTimes, raw.soundTimes)];
  check('pictures move by less than 46 ms, the sound does not', shift[0] < 46 && shift[1] < 2, shift.map((x) => x.toFixed(1)).join(' and ') + ' ms');
  const steps = { type: 'audio', format: 'mp4a', timescale: 48000, delay: 0, mediaTime: 0, n: 6, dts: [0, 1024, 2048, 2040, 3064, 4088], dur: [1024, 1024, -8, 1024, 1024, 0], off: [], size: [] };
  const ends = passthroughAudio(steps).dur.map((s => (d) => (s += d))(0));
  check('a step back in the sound times does not push the rest away from the picture', String(ends) === '1024,2048,2049,3064,4088,5112', String(ends));
  check('a phone held upright stays upright', raw.matrix === out.matrix && r.shown.w === 360 && r.shown.h === 640 && r.shown.n.every((n, i, a) => n <= [2, 22, 42, 54][i] && (!i || n > a[i - 1])), JSON.stringify(r.shown)); // a busy machine paints late, so a picture may be older than its time
  check('the date is there', near(out.created, raw.created || made, 1000) && out.created > 0, out.created);
  check('on any doubt the file stays as the recorder wrote it', Object.values(r.kept).every((k) => k === true), JSON.stringify(r.kept));

  console.log('V8 time-lapse without flicker, slo-mo without stutter');
  r = await lab(page, async (T) => ({
    flicker: await T.lapse(40, (i) => (i % 2 ? 1.06 : 0.95) * (i % 5 ? 1 : 1.04)), // the camera cannot make up its mind
    dusk: await T.lapse(60, (i) => 0.985 ** i),
    lamp: await T.lapse(24, (i) => (i < 12 ? 0.6 : 1.4)),
    known: await T.slomo(true),
    late: await T.slomo(false),
  }));
  const spread = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length) / m; };
  const calm = spread(r.flicker.level.slice(8));
  check('an exposure that jumps from picture to picture is evened out', calm < 0.02 && r.flicker.pictures === 40, 'spread ' + (calm * 100).toFixed(2) + ' % ' + r.flicker.level);
  check('dusk stays dusk', near(r.dusk.level[59], 90 * 0.985 ** 59, 6), r.dusk.level[59] + ' ' + (90 * 0.985 ** 59).toFixed(1));
  check('a lamp switched on stays that way', near(r.lamp.level[11], 54, 2) && near(r.lamp.level[12], 126, 4) && near(r.lamp.level[23], 126, 4), String(r.lamp.level));
  check('slo-mo: an even motion stays even when pictures arrive late', r.known.worst < 2 && r.late.worst > 4 && r.known.pictures > 80, JSON.stringify([r.known, r.late]));
  console.log('       brightness jumps: ' + (calm * 100).toFixed(2) + ' % left; slo-mo: ' + r.known.worst.toFixed(1) + ' instead of ' + r.late.worst.toFixed(1) + ' pixels off the path');

  await clean(page);
}

const clean = async (page) => {
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
};

/** Runs before the app: microphones that are slow to open, and a recorder with the fault of iOS 27. */
function phone() {
  const mic = (window.__mic = { wait: 0, streams: [], live: () => mic.streams.filter((s) => s.getAudioTracks()[0].readyState === 'live').length });
  const camera = navigator.mediaDevices.getUserMedia;
  navigator.mediaDevices.getUserMedia = async (c) => {
    const s = await camera(c);
    if (c.video) return s;
    await new Promise((r) => setTimeout(r, mic.wait));
    mic.streams.push(s);
    return s;
  };
  // Is the touch handler itself running? What comes after an await in it does not count.
  let inTap = false;
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (type !== 'touchend') return listen.call(this, type, fn, o);
    return listen.call(this, type, function (e) {
      inTap = true;
      try { fn.call(this, e); } finally { inTap = false; }
    }, o);
  };
  const Real = window.MediaRecorder;
  window.__starts = [];
  window.MediaRecorder = class extends Real {
    start(ms) {
      window.__starts.push(inTap);
      super.start(ms);
      // WebKit bug 325916: a recorder with sound that starts later than that never gives any data, and never ends.
      if (!inTap && this.stream.getAudioTracks().length) this.ondataavailable = this.onstop = null;
    }
  };
  // Chrome without a graphics chip still has WebGL, only slowly. Good enough to test with.
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, o) { return context.call(this, kind, o && { ...o, failIfMajorPerformanceCaveat: false }); };
}

async function app() {
  const page = await open(browser, { init: phone });
  const live = () => page.evaluate(() => window.__mic.live());
  const starts = () => page.evaluate(() => window.__starts.slice());
  const recording = () => page.waitForFunction(() => !!window.__cam.session, null, { timeout: 9000 });
  const leave = (hidden) => page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  const ui = () => page.evaluate(() => {
    const has = (c) => document.body.classList.contains(c);
    return { starting: has('arming'), recording: has('recording'), busy: window.__cam.busy || !!window.__cam.session, hud: document.getElementById('hud').hidden ? '' : document.getElementById('hudtext').textContent, corner: parseFloat(getComputedStyle(document.querySelector('#shutter i')).borderRadius) };
  });
  const newest = async (n) => {
    await waitCount(page, n);
    await waitIdle(page);
    const rec = (await records(page)).sort((a, b) => b.id - a.id)[0];
    return { ...rec, ...(await lab(page, async (T, id) => T.look((await window.__cam.store.get(id)).blob), rec.id)) };
  };

  console.log('V6 starting, cancelling, leaving');
  const open1 = () => page.waitForFunction(() => window.__mic.live() === 1, null, { timeout: 8000 }).then(() => true, () => false);
  check('Photo leaves the microphone alone', (await live()) === 0);
  await setMode(page, 'video');
  check('in Video it is opened before the tap', await open1(), String(await live()));
  const round = (await ui()).corner;
  await shutter(page);
  await recording();
  check('the recorder starts inside the tap itself', String(await starts()) === 'true', String(await starts()));
  // Chrome's encoder may need seconds for its first picture on a busy machine: go on when there is one.
  let disk = {};
  for (let i = 0; i < 40 && !(disk.bytes > 20000); i++) {
    await page.waitForTimeout(250);
    disk = await page.evaluate(() => new Promise((ok) => {
      const q = indexedDB.open('camera-takes');
      q.onsuccess = () => {
        const d = q.result;
        if (!d.objectStoreNames.length) return d.close(), ok({});
        const t = d.transaction(['takes', 'pieces']);
        const takes = t.objectStore('takes').getAll();
        const pieces = t.objectStore('pieces').getAll();
        t.oncomplete = () => (d.close(), ok({ bytes: pieces.result.reduce((s, p) => s + p.blob.size, 0), thumb: takes.result.map((x) => (x.thumb ? x.thumb.size : 0)).join() }));
      };
    }));
  }
  check('the pieces on the disk have their picture for the gallery', disk.bytes > 20000 && Number(disk.thumb) > 500, JSON.stringify(disk));
  await leave(true);
  let r = await newest(1);
  check('leaving the app ends the recording and keeps it, with sound', r.mode === 'video' && r.duration >= 1 && r.pictures > 15 && r.sound > 40 && !r.fragmented, JSON.stringify({ d: r.duration, p: r.pictures, s: r.sound, f: r.fragmented }));
  check('the microphone is closed at once', (await live()) === 0);
  await leave(false);
  await page.waitForFunction(() => window.__cam.camera.live && !window.__cam.camera.opening && window.__mic.live() === 1, null, { timeout: 9000 }).then(() => check('and open again after coming back', true), () => check('and open again after coming back', false));

  await page.evaluate(() => (window.__mic.wait = 2500));
  await setMode(page, 'photo');
  await setMode(page, 'video');
  await shutter(page);
  await page.waitForTimeout(400);
  let u = await ui();
  check('while the microphone still opens the shutter says "starting", not "stop"', u.starting && !u.recording && /^Starting/.test(u.hud) && u.corner === round, JSON.stringify([u, round]));
  await shutter(page);
  await page.waitForTimeout(200);
  u = await ui();
  check('a second tap calls it off, the controls are free', !u.starting && !u.busy && u.hud === '', JSON.stringify(u));
  await page.waitForTimeout(2200);
  check('nothing is recorded; the late microphone waits for the next tap', (await open1()) && (await starts()).length === 1 && (await count(page)) === 1, JSON.stringify([await starts(), await live()]));
  await shutter(page);
  await recording();
  await page.waitForTimeout(900);
  await shutter(page);
  r = await newest(2);
  check('the next tap records at once, a short clip is kept', String(await starts()) === 'true,true' && r.pictures > 5 && r.sound > 10, JSON.stringify([await starts(), r.pictures, r.sound]));

  await setMode(page, 'photo');
  await setMode(page, 'video');
  await shutter(page); // not called off: the recorder starts late, and on iOS 27 that means without any data
  await recording();
  check('without a microphone in time it starts as soon as it can', (await starts()).at(-1) === false);
  await page.waitForFunction(() => window.__starts.length === 4, null, { timeout: 9000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await shutter(page);
  r = await newest(3);
  check('a recorder that gives no data is started again without sound', (await starts()).length === 4 && r.pictures > 10 && r.sound === 0, JSON.stringify([await starts(), r.pictures, r.sound]));

  console.log('V7 the front camera is painted with WebGL');
  r = await lab(page, async (T) => T.painters(document.getElementById('v')));
  check('WebGL and the 2D canvas give the same colours, straight and mirrored', String(r.gpu) === 'true,false' && r.off < 2 && r.mirrored < 2 && r.wrong > 8, JSON.stringify(r));
  check('a WebGL canvas that stays empty is not used', r.blind === false, JSON.stringify(r));
  console.log('       WebGL against 2D: ' + [r.off, r.mirrored, r.wrong].map((x) => x.toFixed(2)) + ' of 255 (straight, mirrored, and mirrored against straight)');
  await page.evaluate(() => (window.__mic.wait = 0));
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening && window.__mic.live() === 1, null, { timeout: 9000 });
  await page.waitForTimeout(400);
  await shutter(page);
  await recording();
  check('the recorder starts inside the tap here, too', (await starts()).at(-1) === true);
  await page.waitForTimeout(2200);
  const webgl = await page.evaluate(() => {
    const gl = document.querySelector('canvas.offstage').getContext('webgl2');
    if (gl) gl.getExtension('WEBGL_lose_context').loseContext(); // iOS does this when it needs the memory
    return !!gl;
  });
  r = await newest(4);
  const p = await videoProbe(page, r.id, [MARK.red, [1 - MARK.red[0], MARK.red[1]], MARK.green]);
  check('iOS takes the graphics memory away: the recording ends there and is kept', webgl && r.pictures > 15 && r.sound > 40 && !(await ui()).busy, JSON.stringify([webgl, r.pictures, r.sound]));
  check('front picture upright, not mirrored, right colours', color.isRed(p.px[0]) && !color.isRed(p.px[1]) && color.isGreen(p.px[2]), JSON.stringify(p.px));

  await shutter(page);
  await recording();
  await page.waitForTimeout(2200);
  const said = await page.evaluate(() => { // an alarm or a call
    const track = window.__mic.streams.at(-1).getAudioTracks()[0];
    Object.defineProperty(track, 'muted', { value: true, configurable: true });
    track.dispatchEvent(new Event('mute'));
    const text = document.getElementById('toast').textContent;
    delete track.muted;
    return [text, !!window.__cam.session];
  });
  r = await newest(5);
  check('the microphone is interrupted: the recording ends there, says so and is kept', /microphone was interrupted/.test(said[0]) && !said[1] && r.pictures > 15 && r.sound > 40, JSON.stringify([said, r.pictures, r.sound]));
  await shutter(page);
  await recording();
  await page.waitForTimeout(2200);
  const still = await page.evaluate(() => !!window.__cam.session);
  await shutter(page);
  r = await newest(6);
  check('the next recording is not affected', still && r.pictures > 15 && r.sound > 40, JSON.stringify([still, r.pictures, r.sound]));
  await setMode(page, 'photo');
  check('back in Photo the microphone is closed', (await live()) === 0);

  await clean(page);
}

try {
  if (half !== 'app') await files();
  if (half !== 'files') await app();
} finally {
  await browser.close();
  stopServer();
}
const s = summary();
console.log(`\n${s.passes} passed, ${s.failures} failed`);
process.exit(s.failures ? 1 : 0);
