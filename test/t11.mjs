// Group 11: the photo engine inside the app. Several frames become one photo; the plain frame is the safety net.
//   node t11.mjs               everything
//   node t11.mjs touch burst   only these parts
import { startServer, stopServer, launch, open, ready, count, waitCount, waitIdle, records, samples, setMode, shutter, ctl, color, MARK, patchStats, check, summary, dump } from './h.mjs';

const only = process.argv.slice(2);
await startServer();
const browser = await launch();
const FLAT = [0.52, 0.3, 0.14, 0.1]; // smooth part of the scene: its variation is almost all noise

/** The app, with its log in page.lines. */
async function app(opts) {
  const page = await open(browser, opts);
  page.lines = [];
  page.on('console', (m) => m.text().startsWith('[cam] ') && page.lines.push(m.text().slice(6)));
  return page;
}

/** The same with its engine running. trusted: as if it had proven itself on this phone before. */
async function start({ trusted = true, ...opts } = {}) {
  const page = await app(opts);
  await engineUp(page, trusted);
  return page;
}

async function engineUp(page, trusted = true) {
  await page.waitForFunction(() => window.__cam.engine.ready, null, { timeout: 30000 });
  await page.evaluate((trusted) => {
    const e = window.__cam.engine;
    if (trusted) e.wins = 3;
    // The engine's results can be held back, to look at the app while a photo is still being put together.
    const message = e._message.bind(e);
    const waiting = [];
    let hold = false;
    e._message = (m) => (hold && m.t === 'done' ? waiting.push(m) : message(m));
    window.__hold = () => { hold = true; };
    window.__release = () => { hold = false; waiting.splice(0).forEach(message); };
    // Only the photo that was taken first. Its result need not be the first: single frames overtake the merges in the worker.
    window.__one = () => {
      const i = waiting.findIndex((m) => m.id === e.jobs.keys().next().value);
      return i < 0 ? 0 : waiting.splice(i, 1).map(message).length;
    };
  }, trusted);
}

/** Timings that were logged for photos of this kind, as objects. */
const perf = (page, what = 'photo') =>
  page.lines.filter((l) => l.replace(/^\S+ /, '').startsWith(what + ' ') && l.startsWith('perf ')).map((l) => Object.fromEntries(l.split(' ').slice(2).map((p) => p.split('='))));

const finger = async (page) => {
  const box = await page.locator('#shutter').boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  return {
    down: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }),
    up: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
    cancel: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }),
  };
};
/** Leave the app or come back, the way WebKit does it: in the background no animation frames, and timers once a second. */
const hide = (page, on) =>
  page.evaluate((on) => {
    if (!window.__slowed) {
      window.__slowed = true;
      const [raf, timer] = [window.requestAnimationFrame.bind(window), window.setTimeout.bind(window)];
      const late = [];
      window.requestAnimationFrame = (f) => (document.hidden ? late.push(f) : raf(f));
      window.setTimeout = (f, ms = 0, ...a) => timer(f, document.hidden ? Math.max(1000, ms) : ms, ...a);
      document.addEventListener('visibilitychange', () => document.hidden || late.splice(0).forEach(raf));
    }
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => on });
    document.dispatchEvent(new Event('visibilitychange'));
  }, on);
/** Nothing is being developed any more. Asked from outside, because waiting inside the page needs animation frames. */
async function settled(page, ms = 15000) {
  for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await page.evaluate(() => window.__cam.jobs === 0)) return;
  throw new Error('photos are still being developed');
}
/** Quick taps, as a thumb does them. */
const taps = async (page, f, n) => {
  for (let i = 0; i < n; i++) {
    await f.down();
    await page.waitForTimeout(50);
    await f.up();
    await page.waitForTimeout(120);
  }
};

/** Mean colours of a stored photo on a coarse grid. */
const grid = (page, id, nx = 12, ny = 16) =>
  page.evaluate(async ([id, nx, ny]) => {
    const bmp = await createImageBitmap((await window.__cam.store.get(id)).blob);
    const c = document.createElement('canvas');
    c.width = nx * 8; c.height = ny * 8;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const out = [];
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const d = ctx.getImageData(x * 8, y * 8, 8, 8).data;
      const s = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k] / 64;
      out.push(s);
    }
    return out;
  }, [id, nx, ny]);

/** How alike two such grids are: correlation of brightness (framing) and mean difference of colour. */
function alike(a, b) {
  const luma = (g) => g.map(([r, gg, bb]) => 0.299 * r + 0.587 * gg + 0.114 * bb);
  const mean = (v) => v.reduce((p, q) => p + q, 0) / v.length;
  const x = luma(a), y = luma(b), mx = mean(x), my = mean(y);
  let xy = 0, xx = 0, yy = 0;
  x.forEach((v, i) => { xy += (v - mx) * (y[i] - my); xx += (v - mx) ** 2; yy += (y[i] - my) ** 2; });
  const tint = mean(a.flatMap((p, i) => [p[0] - p[1] - (b[i][0] - b[i][1]), p[2] - p[1] - (b[i][2] - b[i][1])].map(Math.abs)));
  return { same: xy / Math.sqrt(xx * yy), tint, light: my - mx };
}

/** Capture data of a stored JPEG: { date, zone, scene, software }. */
async function exif(page, id) {
  const b = Buffer.from(await page.evaluate(async (id) => Array.from(new Uint8Array(await (await window.__cam.store.get(id)).blob.slice(0, 4096).arrayBuffer())), id));
  const at = b.indexOf('Exif\0\0');
  if (at < 0) return {};
  const t = b.subarray(at + 6);
  const out = {};
  const walk = (p) => {
    for (let i = 0, n = t.readUInt16BE(p); i < n; i++) {
      const e = p + 2 + i * 12, tag = t.readUInt16BE(e), len = t.readUInt32BE(e + 4);
      const text = () => t.toString('latin1', t.readUInt32BE(e + 8), t.readUInt32BE(e + 8) + len - 1);
      if (tag === 0x8769) walk(t.readUInt32BE(e + 8));
      if (tag === 0x0131) out.software = text();
      if (tag === 0x9003) out.date = text();
      if (tag === 0x9011) out.zone = text();
      if (tag === 0xa406) out.scene = t.readUInt16BE(e + 8);
    }
  };
  walk(t.readUInt32BE(4));
  return out;
}
const stamp = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + ':' + p(d.getMonth() + 1) + ':' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
const created = (page) => page.evaluate(async () => (await window.__cam.store.all()).map((r) => r.created).reverse()); // oldest first

/** Take a photo and wait until it is finished; returns its record. */
async function take(page) {
  const n = await count(page);
  await shutter(page);
  await waitCount(page, n + 1);
  await waitIdle(page);
  return (await records(page))[0];
}
const scene = (px) => color.isRed(px[0]) && color.isGreen(px[1]) && color.isWhite(px[2]);
const MARKS = [MARK.red, MARK.green, MARK.white];

const parts = {
  async merge() {
    console.log('T60 a photo is put together from several frames');
    const page = await start();
    await page.evaluate(() => { window.__mock.noise = 24; });
    await page.waitForTimeout(300);
    let rec = await take(page);
    const [p] = perf(page);
    check('several frames were merged', p && Number(p.frames) >= 3, JSON.stringify(p));
    check('it is stored once, when it is finished', perf(page).length === 1 && !p.first, JSON.stringify(perf(page)));
    const s = await samples(page, rec.id, MARKS);
    check('full size, right way up, colours right', rec.w === 960 && rec.h === 1280 && scene(s.px), JSON.stringify([rec, s.px]));
    const e = await exif(page, rec.id);
    const [when] = await created(page);
    check('it carries its capture date', e.date === stamp(when) && /^[+-]\d\d:\d\d$/.test(e.zone) && e.scene === 0 && /^Camera \d/.test(e.software), JSON.stringify(e));
    await dump(page, rec.id, 'out-merged.jpg');
    const good = await patchStats(page, rec.id, FLAT);
    await page.evaluate(() => window.__cam.app.set('enhance', false));
    rec = await take(page);
    const plain = await patchStats(page, rec.id, FLAT);
    check('less than half the noise of a single frame', good.std < plain.std * 0.5, plain.std.toFixed(2) + ' -> ' + good.std.toFixed(2));
    check('a single frame carries its date as well', (await exif(page, rec.id)).date === stamp((await created(page))[1]));
    return page;
  },

  async same() {
    console.log('T61 framing, mirror and filter are those of the preview');
    const page = await start();
    await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/coffee.png'); });
    const both = async (name) => {
      await page.waitForTimeout(250);
      const merged = await take(page);
      await page.evaluate(() => { window.__cam.state.enhance = false; });
      const plain = await take(page);
      await page.evaluate(() => { window.__cam.state.enhance = true; });
      const a = alike(await grid(page, plain.id), await grid(page, merged.id));
      const p = perf(page).at(-2);
      check(name, Number(p.frames) > 1 && Math.abs(plain.w - merged.w) < 2 && Math.abs(plain.h - merged.h) < 2 && a.same > 0.985 && a.tint < 6, JSON.stringify({ ...a, plain: plain.w + 'x' + plain.h, merged: merged.w + 'x' + merged.h, frames: p.frames }));
    };
    await page.evaluate(() => { Object.assign(window.__cam.state, { aspect: '16:9', filter: 'vivid', ev: 0.5 }); });
    await both('16:9, filter and exposure');
    await page.evaluate(() => { Object.assign(window.__cam.state, { aspect: '1:1', filter: 'none', ev: 0, mirrorFront: true }); });
    await page.locator('#flip').tap();
    await page.waitForFunction(() => window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening);
    await both('1:1, front camera, mirrored');
    await page.evaluate(() => { window.__mock.noCaps = true; Object.assign(window.__cam.state, { mirrorFront: false, aspect: '4:3' }); });
    await page.locator('#flip').tap();
    await page.waitForFunction(() => !window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening);
    await page.evaluate(() => { window.__cam.camera.setZoom(1.7); });
    await both('zoom done by the app');
    return page;
  },

  async first() {
    console.log('T62 until the engine has proven itself, the plain frame is stored first');
    const page = await start({ trusted: false });
    await page.evaluate(() => window.__hold());
    await shutter(page);
    await waitCount(page, 1);
    const a = (await records(page))[0];
    check('the plain photo is there while the engine still works', perf(page).length === 1 && perf(page)[0].first === 'plain' && (await page.evaluate(() => window.__cam.jobs)) === 1, JSON.stringify(perf(page)));
    await page.evaluate(() => window.__release());
    await waitIdle(page);
    const b = await records(page);
    check('the better one takes its place', b.length === 1 && b[0].id === a.id && b[0].size !== a.size && Number(perf(page)[1].frames) > 1, JSON.stringify([a, b, perf(page)]));
    check('one photo is remembered as a success', (await page.evaluate(() => JSON.parse(localStorage.getItem('cam.engine.v1')).wins)) === 1);

    await page.evaluate(() => window.__hold());
    await shutter(page);
    await waitCount(page, 2);
    await page.evaluate(async () => window.__cam.store.del((await window.__cam.store.latest()).uid));
    await page.evaluate(() => window.__release());
    await waitIdle(page);
    await page.waitForTimeout(300);
    check('a photo deleted meanwhile stays deleted', (await count(page)) === 1);
    const back = await page.evaluate(async () => {
      const { store } = window.__cam;
      const rec = await store.latest();
      const better = store.replace(rec.uid, { w: 1 }); // reads the photo from the disk first ...
      await Promise.all([store.del(rec.uid), better]); // ... and the user deletes it just then
      return { better: !!(await better), left: await store.count() };
    });
    check('also when it is deleted while the better one is being filed', !back.better && back.left === 0, JSON.stringify(back));
    await take(page);
    await take(page);
    check('after three good ones a photo is stored once', !perf(page).at(-1).first && !perf(page).at(-1).then && Number(perf(page).at(-1).frames) > 1, JSON.stringify(perf(page).at(-1)));
    return page;
  },

  async spoiled() {
    console.log('T79 the page cannot write the file: iOS hands out one black pixel, or nothing');
    const page = await start({ trusted: false }); // so the page stores the plain frame first
    await page.evaluate(() => {
      const real = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (done, ...a) {
        const way = this.width > 500 && window.__spoil.shift();
        if (!way) return real.call(this, done, ...a);
        if (way === 'nothing') return void setTimeout(done, 0, null);
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        c.getContext('2d').fillRect(0, 0, 1, 1);
        real.call(c, done, ...a);
      };
    });
    /** Take a photo while the engine is held back. ways: what becomes of the next files the page writes. */
    const shoot = async (...ways) => {
      await page.evaluate((ways) => { window.__spoil = ways; window.__hold(); }, ways);
      await shutter(page);
    };
    await shoot('pixel');
    await waitCount(page, 1);
    const s = await samples(page, (await records(page))[0].id, MARKS);
    check('one pixel: the file is written once more, and the photo is whole', s.w === 960 && s.h === 1280 && scene(s.px), JSON.stringify(s));
    await page.evaluate(() => window.__release());
    await waitIdle(page);

    await shoot('nothing');
    await page.waitForFunction(() => !window.__spoil.length);
    await page.waitForTimeout(300);
    const early = await count(page);
    await page.evaluate(() => window.__release());
    await waitCount(page, 2, 8000).catch(() => {});
    await waitIdle(page);
    check('the plain frame is lost: the photo of the engine is stored all the same', early === 1 && (await count(page)) === 2 && Number(perf(page).at(-1).frames) > 1 && (await page.locator('#toast').isHidden()), early + ' ' + JSON.stringify(perf(page).at(-1)));

    await shoot('pixel', 'pixel');
    await page.waitForFunction(() => !window.__spoil.length);
    await page.evaluate(() => window.__cam.engine._fail('test'));
    page.ended = true;
    await waitIdle(page);
    check('nothing worked: no false photo, and the user is told', (await count(page)) === 2 && /Could not save that photo/.test(await page.locator('#toast').textContent()), (await count(page)) + ' ' + (await page.locator('#toast').textContent()));
    return page;
  },

  async dies() {
    console.log('T63 the engine stops answering');
    const page = await start();
    await page.evaluate(() => { window.__cam.engine.patience = 7; });
    const t = Date.now();
    await shutter(page);
    await shutter(page);
    await page.evaluate(() => window.__cam.engine.worker.terminate());
    page.ended = true;
    await waitCount(page, 2, 12000);
    check('the plain photos are stored all the same, and the wait is not paid twice', Date.now() - t < 6500, Date.now() - t + ' ms');
    const rec = (await records(page))[0];
    const s = await samples(page, rec.id, MARKS);
    check('and shows the scene', scene(s.px), JSON.stringify(s.px));
    check('it has its date', (await exif(page, rec.id)).date === stamp((await created(page)).at(-1)));
    await page.waitForFunction(() => window.__cam.engine.restarts === 1 && window.__cam.engine.ready, null, { timeout: 25000 });
    check('the reason is in the log', page.lines.some((l) => /engine off no sign of life/.test(l)), page.lines.filter((l) => /engine/.test(l)).join(' | '));
    await take(page);
    check('a new engine takes over', Number(perf(page).at(-1).frames) > 1, JSON.stringify(perf(page).at(-1)));
    return page;
  },

  async left() {
    console.log('T64 the app is left while two photos are being put together');
    const page = await start();
    await page.evaluate(() => window.__hold());
    await shutter(page);
    await page.waitForTimeout(120);
    await shutter(page);
    await page.waitForTimeout(60);
    check('nothing is stored yet', (await count(page)) === 0);
    const t = Date.now();
    await hide(page, true);
    await waitCount(page, 2, 8000);
    check('both plain photos are stored at once', Date.now() - t < 2500 && perf(page).every((p) => p.first === 'plain'), Date.now() - t + ' ms ' + JSON.stringify(perf(page)));
    check('closing the app now would not count as a crash', (await page.evaluate(() => JSON.parse(localStorage.getItem('cam.engine.v1')).busy)) === false);
    // What the engine had finished arrives after all: it was left for good, so the plain photos stay.
    await page.evaluate(() => window.__release());
    await settled(page);
    await page.waitForTimeout(300);
    check('and stay as they are', (await count(page)) === 2 && perf(page).length === 2, JSON.stringify(perf(page)));
    await hide(page, false);
    await ready(page);
    await take(page);
    check('and photos go on as before', !perf(page).at(-1).first && Number(perf(page).at(-1).frames) > 1, JSON.stringify(perf(page).at(-1)));
    return page;
  },

  async touch() {
    console.log('T65 the photo shows the moment of the touch');
    const page = await start();
    const f = await finger(page);
    // Two scenes of the same shapes: green before the touch, red after it.
    await page.evaluate(async () => {
      const make = (hue) => {
        const c = document.createElement('canvas');
        c.width = 960; c.height = 1280;
        const x = c.getContext('2d');
        x.fillStyle = `hsl(${hue} 70% 40%)`;
        x.fillRect(0, 0, 960, 1280);
        for (let i = 0; i < 60; i++) { x.fillStyle = `hsl(${hue} 60% ${20 + (i % 7) * 9}%)`; x.fillRect((i * 173) % 900, (i * 331) % 1200, 60, 80); }
        return createImageBitmap(c);
      };
      window.__a = await make(130);
      window.__b = await make(0);
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const x = c.getContext('2d', { willReadFrequently: true });
      window.__shows = (green) => {
        x.drawImage(document.getElementById('v'), 0, 0, 1, 1);
        const [r, g] = x.getImageData(0, 0, 1, 1).data;
        return green ? g > r + 25 : r > g + 25;
      };
      window.addEventListener('pointerdown', () => { window.__down = performance.now(); }, true);
      window.addEventListener('pointerup', () => { window.__rested = Math.round(performance.now() - window.__down); }, true);
    });
    const green = ([r, g]) => g > r + 25;
    /** Touch while it is green, lift when it is red. On a busy machine the finger can rest longer than the app waits for it (0.6 s): then again. */
    const press = async (rest) => {
      for (let tries = 5; ; tries--) {
        const n = await count(page);
        await page.evaluate(() => { window.__mock.image = window.__a; });
        await page.waitForFunction(() => window.__shows(true));
        await page.waitForTimeout(150);
        await f.down();
        await page.evaluate(() => { window.__mock.image = window.__b; });
        await page.waitForFunction(() => window.__shows(false));
        await page.waitForTimeout(rest);
        await f.up();
        await waitCount(page, n + 1);
        await waitIdle(page);
        page.rested = await page.evaluate(() => window.__rested);
        if (rest < 500 && page.rested > 560 && tries > 1) continue;
        return (await samples(page, (await records(page))[0].id, [[0.5, 0.5], [0.2, 0.8]])).px;
      }
    };
    const story = (px) => JSON.stringify(px) + ' rested ' + page.rested + ' ms; ' + page.lines.slice(-7).join(' | ');
    await page.evaluate(() => { window.__cam.state.enhance = false; });
    let px = await press(60);
    check('plain photo: what was there at the touch', px.every(green), story(px));
    await page.evaluate(() => { window.__cam.state.enhance = true; });
    px = await press(60);
    check('with the engine: the same', px.every(green), story(px)); // it may keep the plain frame here: the frames do not belong together

    // A swipe that starts on the shutter, or a call: iOS takes the touch away.
    const n = await count(page);
    await f.down();
    await page.waitForTimeout(60);
    check('the engine starts with the touch', (await page.evaluate(() => window.__cam.engine.jobs.size)) === 1);
    await f.cancel();
    await page.waitForTimeout(400);
    check('a cancelled touch leaves nothing behind', (await count(page)) === n && (await page.evaluate(() => window.__cam.engine.jobs.size === 0 && window.__cam.darkroom.waiting === 0)));

    // Portrait has no series, so a finger may rest on the shutter and wait for the moment.
    await page.evaluate(() => { window.__cam.state.enhance = false; window.__mock.image = window.__a; });
    await setMode(page, 'portrait');
    px = await press(900);
    check('a finger that rests: the moment it is lifted', !px.some(green), story(px));
    return page;
  },

  async series() {
    console.log('T66 quick taps never wait');
    const page = await start();
    const f = await finger(page);
    await page.evaluate(() => {
      window.__hold();
      window.__taps = [];
      window.addEventListener('pointerdown', () => window.__taps.push(Date.now()), true);
    });
    await taps(page, f, 4);
    const waiting = await page.evaluate(() => window.__cam.darkroom.waiting);
    check('four photos are in hand while none is finished', waiting === 3 && (await count(page)) === 0, 'waiting ' + waiting);
    await taps(page, f, 1);
    const fifth = await page.evaluate(() => window.__cam.busy);
    await page.waitForFunction(() => window.__one(), null, { timeout: 3000 });
    const free = await page.waitForFunction(() => !window.__cam.busy, null, { timeout: 1500 }).then(() => true, () => false);
    check('the fifth waits for one of them to be finished, not for two', fifth && free, JSON.stringify([fifth, free]));
    await page.evaluate(() => window.__release());
    await waitCount(page, 5);
    await waitIdle(page);
    const at = (await created(page)).slice(0, 4);
    const late = await page.evaluate((at) => at.map((t, i) => t - window.__taps[i]), at);
    check('each one shows its own tap', at.length === 4 && late.every((ms) => ms >= 0 && ms < 40), JSON.stringify(late));
    const all = await records(page);
    check('all of them at full size', all.every((r) => r.w === 960 && r.h === 1280 && r.mode === 'photo'), JSON.stringify(all));
    return page;
  },

  async burst() {
    console.log('T67 a series (long press) is developed in the worker');
    const page = await start();
    const f = await finger(page);
    await page.evaluate(() => {
      window.__blobs = 0;
      const real = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...a) { if (this.width > 500) window.__blobs++; return real.apply(this, a); };
    });
    await f.down();
    await page.waitForTimeout(1900);
    await f.up();
    await waitIdle(page);
    const all = await records(page);
    check('several shots, at full size', all.length >= 4 && all.every((r) => r.mode === 'burst' && r.w === 960 && r.h === 1280), JSON.stringify(all.map((r) => [r.mode, r.w, r.h])));
    check('nothing was encoded on the page', (await page.evaluate(() => window.__blobs)) === 0);
    console.log('   ' + all.length + ' shots in 1.5 s, saved after ' + perf(page, 'burst').map((p) => p.saved).join(', ') + ' ms');
    // The engine fails in the middle: every shot that was taken has to be there.
    await page.evaluate(() => window.__cam.store.clear());
    await f.down();
    await page.waitForTimeout(700);
    await page.evaluate(() => window.__hold());
    await page.waitForTimeout(400);
    await page.evaluate(() => window.__cam.engine._fail('test'));
    page.ended = true;
    await page.waitForTimeout(500);
    await f.up();
    await waitIdle(page);
    const taken = perf(page, 'shutter').length;
    check('no shot is lost when the engine fails', (await count(page)) + all.length === taken, (await count(page)) + ' + ' + all.length + ' of ' + taken);
    return page;
  },

  async switch() {
    console.log('T68 the switch in Settings');
    const page = await start();
    const flip = async () => {
      await ctl(page, 'settings').tap();
      await page.waitForFunction(() => document.querySelectorAll('#setbody .row').length > 8);
      await page.getByRole('switch', { name: 'Enhance photos' }).tap();
      await page.locator('#setclose').tap();
    };
    await flip();
    check('switched off', (await page.evaluate(() => window.__cam.state.enhance)) === false);
    await take(page);
    check('photos are single frames now', !perf(page).at(-1).frames, JSON.stringify(perf(page).at(-1)));
    await page.reload();
    await ready(page);
    await engineUp(page);
    check('still off after a restart', (await page.evaluate(() => window.__cam.state.enhance)) === false);
    await flip();
    await take(page);
    check('switched on again, photos are merged', Number(perf(page).at(-1).frames) > 1, JSON.stringify(perf(page).at(-1)));
    return page;
  },

  async night() {
    console.log('T69 night');
    const page = await start();
    await page.evaluate(() => { Object.assign(window.__mock, { dim: 0.22, noise: 20, shake: 2 }); });
    await setMode(page, 'night');
    await page.evaluate(() => {
      window.__said = new Set();
      const box = document.getElementById('busytext');
      new MutationObserver(() => window.__said.add(box.textContent)).observe(box, { childList: true, characterData: true, subtree: true });
    });
    const rec = await take(page);
    const said = await page.evaluate(() => [...window.__said]);
    check('progress is shown', said.some((s) => /Hold still. 3\/10/.test(s)) && said.filter((s) => /\d\/10/.test(s)).length >= 6, JSON.stringify(said));
    const p = perf(page, 'night').filter((l) => l.size).at(-1);
    check('saved at full size from many frames', rec.mode === 'night' && rec.w === 960 && rec.h === 1280 && Number(p.frames) >= 8, JSON.stringify([rec, p]));
    check('marked as a night scene', (await exif(page, rec.id)).scene === 3);
    await page.evaluate(() => window.__hold());
    await shutter(page);
    await page.waitForFunction(() => window.__cam.jobs > 0, null, { timeout: 20000 });
    await page.evaluate(() => window.__cam.engine._fail('test'));
    page.ended = true;
    await waitCount(page, 2);
    await waitIdle(page);
    check('the user is told when the frames could not be combined', /single one was saved/.test(await page.locator('#toast').textContent()), await page.locator('#toast').textContent());
    return page;
  },

  async portrait() {
    console.log('T71 a portrait is safe before it is blurred');
    const page = await start();
    await setMode(page, 'portrait');
    await page.evaluate(() => {
      // The portrait worker, played by the test: it answers when told to, with a picture in one colour.
      window.__asked = [];
      window.__cam.portraits.photo = () => new Promise((resolve) => window.__asked.push(async (colour) => {
        const c = document.createElement('canvas');
        c.width = 96; c.height = 128;
        const x = c.getContext('2d');
        x.fillStyle = colour;
        x.fillRect(0, 0, 96, 128);
        resolve({ blob: await new Promise((r) => c.toBlob(r, 'image/jpeg')), thumb: null, w: 96, h: 128, kind: 'people', info: {} });
      }));
      const e = window.__cam.engine;
      const shoot = e.shoot.bind(e);
      window.__shots = 0;
      e.shoot = (...a) => (window.__shots++, shoot(...a));
    });
    const asked = (n) => page.waitForFunction((n) => window.__asked.length >= n, n, { timeout: 15000 });
    const answer = (i, colour) => page.evaluate(([i, colour]) => window.__asked[i](colour), [i, colour]);
    const colours = async () => {
      const out = [];
      for (const r of await records(page)) out.push((await samples(page, r.id, [[0.5, 0.5]])).px[0]);
      return out;
    };
    const f = await finger(page);
    await taps(page, f, 1);
    await asked(1);
    check('the first one on this phone is stored before the blur', (await count(page)) === 1 && perf(page, 'portrait')[0].first === 'plain', JSON.stringify(perf(page, 'portrait')));
    await answer(0, '#10c020');
    await waitIdle(page);
    check('and gets it afterwards', (await count(page)) === 1 && color.isGreen((await colours())[0]), JSON.stringify(await colours()));

    await page.evaluate(() => { window.__cam.portraits.proven = true; window.__shots = 0; });
    await taps(page, f, 2);
    await asked(2);
    check('two in a row: one merge, the second is a single frame', (await page.evaluate(() => window.__shots)) === 1 && (await page.evaluate(() => window.__cam.darkroom.waiting)) === 2);
    check('a proven phone stores a portrait once', (await count(page)) === 1);
    const t = Date.now();
    await hide(page, true);
    await waitCount(page, 3, 12000);
    check('left: both are stored at once, as they are', Date.now() - t < 2500, Date.now() - t + ' ms');
    await answer(1, '#e01010');
    await page.waitForTimeout(400);
    check('what was made in the background is not used', !(await colours()).some(color.isRed), JSON.stringify(await colours()));
    await hide(page, false);
    await asked(4);
    await answer(2, '#10c020');
    await answer(3, '#10c020');
    await waitIdle(page);
    check('back again: both are made anew', (await count(page)) === 3 && (await colours()).every(color.isGreen), JSON.stringify(await colours()));

    // Without the worker the older effect paints on the page, into the only copy.
    await page.evaluate(async () => {
      window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png');
      window.__cam.portraits.photo = async () => null;
      const real = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h, ...a) {
        if (w === 540 && h === 720 && window.__leave) window.__leave = window.__leave(); // in the middle of the effect
        return real.call(this, x, y, w, h, ...a);
      };
    });
    await page.waitForTimeout(400);
    const lines = perf(page, 'portrait').length;
    await taps(page, f, 1);
    await waitCount(page, 4);
    await waitIdle(page);
    const old = perf(page, 'portrait').slice(lines);
    check('the older effect: first the photo as it is, then the portrait', old.length === 2 && old[0].first === 'plain' && !old[1].first, JSON.stringify(old));
    await page.evaluate(() => {
      window.__leave = () => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    await taps(page, f, 1);
    await page.waitForFunction(() => document.hidden, null, { timeout: 15000, polling: 100 });
    check('left in the middle of it: the photo is stored already', (await count(page)) === 5);
    await hide(page, false);
    await waitIdle(page);
    const left = perf(page, 'portrait').slice(lines + 2);
    check('and what was painted then is not used', left.length === 1 && left[0].first === 'plain' && (await count(page)) === 5, JSON.stringify(left));
    return page;
  },

  async memory() {
    console.log('T72 the most there is in memory at once');
    const page = await app({
      init: () => {
        // Large enough for the small copy of a series shot to be smaller than the photo; few pictures a second, to save work.
        Object.assign(window.__mock, { maxDim: 2560, maxFps: 8 });
        // Every canvas of the page, and the largest number that was large at the same time.
        const all = [];
        const make = document.createElement.bind(document);
        document.createElement = (name, ...a) => {
          const n = make(name, ...a);
          if (String(name).toLowerCase() === 'canvas') all.push(n);
          return n;
        };
        window.__open = new Map(); // shots the engine has not answered yet, see below: answer -> is it a merge?
        window.__now = () => {
          const own = all.filter((c) => !window.__mock.tracks.some((t) => t.canvas === c)).map((c) => c.width * c.height);
          return { full: own.filter((n) => n > 4e6).length, small: own.filter((n) => n > 2e6 && n <= 4e6).length, merges: [...window.__open.values()].filter(Boolean).length };
        };
        window.__most = window.__now();
        for (const side of ['width', 'height']) {
          const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side);
          Object.defineProperty(HTMLCanvasElement.prototype, side, {
            ...d,
            set(v) {
              d.set.call(this, v);
              for (const [k, n] of Object.entries(window.__now())) window.__most[k] = Math.max(window.__most[k], n);
            },
          });
        }
      },
    });
    await page.evaluate(() => {
      // The engine is played by the test: it notes what it is asked for and answers when told to. What counts is what the app holds meanwhile.
      const e = window.__cam.engine;
      const v = document.getElementById('v');
      const jpeg = async () => {
        const c = document.createElement('canvas');
        c.width = c.height = 16;
        c.getContext('2d').fillRect(0, 0, 16, 16);
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
        return { blob, thumb: blob, w: 16, h: 16, info: {} };
      };
      window.__shots = [];
      window.__answer = (on) => {
        window.__direct = on;
        for (const end of [...window.__open.keys()]) jpeg().then(end);
      };
      e._fail('played by the test', true);
      Object.assign(e, {
        ready: true, wins: 3, strikes: 0, asked: true, upright: v.videoWidth + 'x' + v.videoHeight,
        worker: { postMessage() {}, terminate() {} },
        start: async () => false,
        encode: jpeg,
        shoot(video, o) {
          if (o.look === 'plain' && e.upright !== video.videoWidth + 'x' + video.videoHeight) return null;
          window.__shots.push({ look: o.look, most: o.most, others: window.__open.size, ...window.__now() });
          let end;
          const result = new Promise((resolve, reject) => {
            end = (out) => window.__open.delete(end) && (out ? resolve(out) : reject(new Error('dropped')));
          });
          result.catch(() => {});
          window.__open.set(end, o.most > 1);
          if (window.__direct) jpeg().then(end);
          return { result, taken: Promise.resolve(o.most), stop() {}, proof() {}, drop: () => end() };
        },
      });
    });
    const most = () => page.evaluate(() => { const m = window.__most; window.__most = window.__now(); return m; });
    /** The engine answers nothing until this is called with true. */
    const answer = (on) => page.evaluate((on) => window.__answer(on), on);
    const asked = () => page.evaluate(() => window.__shots.splice(0));
    const f = await finger(page);
    await most();

    await taps(page, f, 5);
    const quick = await page.evaluate(() => ({ ...window.__most, waits: window.__cam.busy }));
    check('quick taps: two photos at full size and two small copies, two merges, then the shutter waits', quick.full === 2 && quick.small === 2 && quick.merges === 2 && quick.waits, JSON.stringify([quick, await asked()]));
    await answer(true);
    await waitCount(page, 5);
    await waitIdle(page);
    check('nothing is left in memory', (await page.evaluate(() => { const n = window.__now(); return n.full + n.small + n.merges; })) === 0);

    const upright = await page.evaluate(() => { const e = window.__cam.engine, size = e.upright; e.upright = ''; window.__direct = false; return size; });
    await most();
    await taps(page, f, 4);
    const refused = await most();
    check('the engine takes no single frames (dark, just back, phone turned): two photos at full size', refused.full === 2 && refused.small === 0 && refused.merges === 2, JSON.stringify([refused, await asked()]));
    await page.evaluate((size) => { window.__cam.engine.upright = size; }, upright);
    await answer(true);
    await waitIdle(page);

    await page.evaluate(() => { window.__direct = false; });
    await asked();
    await most();
    await f.down();
    await page.waitForFunction(() => window.__open.size === 4, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500); // time for a fifth
    const series = await most();
    await f.up();
    const shots = await asked();
    // The one at full size is the touch that turned into a series.
    check('a series: four small copies at most', series.full <= 1 && series.small === 4 && shots.length === 5 && shots.slice(1).every((s) => s.look === 'plain' && s.most === 1), JSON.stringify([series, shots]));
    await answer(true);
    await waitIdle(page);

    await page.evaluate(() => { window.__direct = false; });
    await asked();
    await taps(page, f, 2);
    await setMode(page, 'night');
    await shutter(page);
    await page.waitForTimeout(700);
    const before = await asked();
    check('night waits for the photos before it', before.length === 2 && before.every((s) => s.look === 'photo') && (await page.evaluate(() => window.__cam.busy)), JSON.stringify(before));
    await answer(true);
    await page.waitForFunction(() => window.__shots.length > 0, null, { timeout: 15000 });
    const [night] = await asked();
    check('and starts with empty hands', night.look === 'night' && night.others === 0 && night.full === 0 && night.small === 0, JSON.stringify(night));
    await waitIdle(page);

    await setMode(page, 'photo');
    await page.evaluate(() => { window.__cam.portraits.photos = 1; });
    await take(page);
    check('while a portrait is being made a photo is a single frame', (await asked()).length === 0);
    await page.evaluate(() => { window.__cam.portraits.photos = 0; });
    return page;
  },

  async lost() {
    console.log('T79 iOS ends its graphics process: no black photo without a word, and the engine asks for less');
    const page = await start({
      trusted: false,
      init: () => {
        // The next so many full-size canvases are emptied just before the page writes them to a file, as WebKit leaves them.
        window.__drop = 0;
        const empty = (c) => {
          if (!(c instanceof HTMLCanvasElement) || c.width < 900 || window.__drop < 1) return;
          window.__drop--;
          const x = c.getContext('2d');
          x.setTransform(1, 0, 0, 1, 0, 0);
          x.fillStyle = '#000';
          x.fillRect(0, 0, c.width, c.height);
        };
        const { toBlob } = HTMLCanvasElement.prototype;
        HTMLCanvasElement.prototype.toBlob = function (...a) { empty(this); return toBlob.apply(this, a); };
        const bitmap = window.createImageBitmap.bind(window);
        window.createImageBitmap = (from, ...a) => { if (!a.length) empty(from); return bitmap(from, ...a); };
      },
    });
    const drop = (n) => page.evaluate((n) => { window.__drop = n; }, n);
    const toast = () => page.locator('#toast').textContent();
    const sees = async (i = 0) => scene((await samples(page, (await records(page))[i].id, MARKS)).px);
    await page.evaluate(() => window.__cam.app.set('enhance', false));

    await drop(1);
    await shutter(page);
    await waitCount(page, 1);
    await waitIdle(page);
    check('the canvas was lost, the camera is there: a new picture is taken, and the app says so', (await sees()) && /a moment later/.test(await toast()), await toast());
    await drop(1);
    await page.evaluate(() => { document.getElementById('shutter').addEventListener('click', () => window.__mock.mute(true), { once: true }); });
    await shutter(page);
    await page.waitForFunction(() => /take it again/.test(document.getElementById('toast').textContent), null, { timeout: 8000 }).catch(() => {});
    await waitIdle(page);
    check('the camera went down as well: nothing black is stored, and the user is told', (await count(page)) === 1 && /Could not save that photo/.test(await toast()), (await count(page)) + ' ' + (await toast()));
    await page.evaluate(() => window.__mock.mute(false));

    await page.waitForTimeout(5500); // so long after an interruption a black photo is no longer put down to it
    await page.evaluate(() => { window.__mock.dim = 0; });
    await page.waitForTimeout(600);
    await shutter(page);
    await waitCount(page, 2);
    await waitIdle(page);
    const covered = (await samples(page, (await records(page))[0].id, MARKS)).px;
    check('a covered lens: the black photo is stored', covered.every((p) => Math.max(...p) < 12), JSON.stringify(covered));
    await page.evaluate(() => { window.__mock.dim = 1; window.__cam.app.set('enhance', true); });
    await page.waitForTimeout(600);

    await page.waitForFunction(() => window.__cam.engine.ready, null, { timeout: 25000 });
    await drop(1);
    await shutter(page);
    await waitCount(page, 3);
    await waitIdle(page);
    check('the plain frame was lost: there is a photo, not a black one', await sees());

    // The context goes while the engine puts a photo together.
    await page.evaluate(() => {
      const e = window.__cam.engine;
      const shoot = e.shoot.bind(e);
      window.__most = [];
      e.shoot = (v, o) => (window.__most.push(o.most), shoot(v, o));
    });
    const lose = async (n) => {
      await page.evaluate(() => { window.__cam.engine.wins = 3; window.__hold(); });
      await shutter(page);
      await page.waitForFunction(() => [...window.__cam.engine.jobs.values()].some((j) => j.merging), null, { timeout: 5000 });
      await page.evaluate(() => { window.__cam.engine._message({ t: 'lost', why: 'graphics context lost' }); window.__release(); });
      await waitCount(page, n);
      await waitIdle(page);
      return page.evaluate(() => { const e = window.__cam.engine; return { strikes: e.strikes, trusted: e.trusted, kept: JSON.parse(localStorage.getItem('cam.engine.v1')).strikes }; });
    };
    const once = await lose(4);
    check('lost while merging: the photo is there, and it is remembered', (await sees()) && once.strikes === 1 && !once.trusted && once.kept === 1, JSON.stringify(once));
    await page.waitForFunction(() => window.__cam.engine.ready, null, { timeout: 25000 });
    await page.waitForTimeout(500);
    const lines = perf(page).length;
    await page.evaluate(() => { window.__most = []; });
    await shutter(page);
    await waitCount(page, 5);
    await waitIdle(page);
    const next = perf(page).slice(lines);
    check('the next photo: stored plain first, and made from three frames at most', next[0].first === 'plain' && (await page.evaluate(() => window.__most[0])) === 3, JSON.stringify(next));
    const twice = await lose(6);
    check('after the second time the engine stays off, and photos are taken without it', twice.kept === 2 && (await sees()) && (await page.evaluate(() => !window.__cam.engine.ready && /switched off/.test(window.__cam.engine.why))), JSON.stringify(twice));
    page.ended = true;
    return page;
  },

  async import() {
    console.log('T70 photos from the system camera get their date');
    const page = await start();
    const jpeg = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 640; c.height = 480;
      const x = c.getContext('2d');
      x.fillStyle = '#c33';
      x.fillRect(0, 0, 640, 480);
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
      return Array.from(new Uint8Array(await b.arrayBuffer()));
    });
    await page.locator('#pickphoto').setInputFiles({ name: 'image.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) });
    await waitCount(page, 1);
    await waitIdle(page);
    const rec = (await records(page))[0];
    const e = await exif(page, rec.id);
    await dump(page, rec.id, 'out-import.jpg');
    check('date added, picture untouched', rec.mode === 'native' && e.date === stamp((await created(page))[0]) && rec.size > jpeg.length && rec.size < jpeg.length + 600, JSON.stringify([rec, e, jpeg.length]));
    return page;
  },
};

for (const [name, run] of Object.entries(parts)) {
  if (only.length && !only.includes(name)) continue;
  const t = Date.now();
  try {
    const page = await run();
    // Frames that were on their way to a worker the test has ended cannot be closed by anybody.
    const errors = page.errors.filter((e) => !(page.ended && /VideoFrame was garbage collected/.test(e)));
    check('no console errors', errors.length === 0, errors.join(' | '));
    check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0);
  } catch (e) {
    check(name + ' ran to its end', false, e.stack.split('\n').slice(0, 5).join(' '));
  }
  for (const c of browser.contexts()) await c.close();
  console.log('   (' + ((Date.now() - t) / 1000).toFixed(1) + ' s)');
}
await browser.close();
stopServer();
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
