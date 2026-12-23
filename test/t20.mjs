// Group 20: the live background blur (Portrait preview, Cinematic): outline in a worker, picture drawn by the graphics processor.
// Only some parts of it:  node test/t20.mjs preview | cinematic | ways
import { Settle } from '../src/live/settle.js';
import { toInput } from '../src/live/person.js';
import { compare } from '../src/live/compose.js';
import { startServer, stopServer, launch, open, waitCount, waitIdle, records, setMode, shutter, check, summary, patchStats, videoProbe } from './h.mjs';

const only = process.argv.slice(2);
const part = (name) => !only.length || only.includes(name);

console.log('outline over time');
{
  const N = 1000;
  const mask = (share, v = 255) => Uint8Array.from({ length: N }, (_, i) => (i < N * share ? v : 0));
  const s = new Settle();
  const add = s.add.bind(s);
  s.add = (m) => add(m, 100);
  s.add(mask(0.02));
  check('two percent of the picture is not a subject yet', s.active === false, s.coverage);
  s.add(mask(0.2));
  check('a subject counts from its first outline on', s.active === true && Math.abs(s.coverage - 0.2) < 0.01, s.coverage);
  for (let i = 0; i < 9; i++) s.add(mask(0.024));
  check('a little less than needed to start does not end it', s.active === true, s.coverage);
  for (let i = 0; i < 9; i++) s.add(mask(0.01));
  check('gone is gone', s.active === false, s.coverage);
  const f = new Settle();
  f.add(new Uint8Array(4).fill(128), 2);
  const step = f.add(new Uint8Array(4).fill(148), 2)[0]; // flicker of 20
  const jump = f.add(new Uint8Array(4).fill(255), 2)[0]; // the subject has moved here
  check('flicker is damped, movement is not', step > 130 && step < 142 && jump > 230, step + ' ' + jump);

  const W = 256;
  const spots = (list) => {
    const m = new Uint8Array(W * W);
    for (const [cx, cy, r, v] of list) for (let i = 0; i < m.length; i++) if (((i % W) - cx) ** 2 + ((i >> 8) - cy) ** 2 < r * r) m[i] = v;
    return m;
  };
  // A subject with a small hole and a real gap (between an arm and the body), and a speck on the wall.
  const o = new Settle().add(spots([[128, 160, 90, 250], [120, 150, 8, 60], [150, 200, 20, 20], [30, 30, 7, 240]]), W);
  const v = (x, y) => o[y * W + x];
  check('a small hole in the subject is closed, a real gap stays', v(120, 150) === 255 && v(150, 200) === 20, v(120, 150) + ' ' + v(150, 200));
  check('a speck in the background is dropped, the subject stays', v(30, 30) === 0 && v(60, 160) === 250, v(30, 30) + ' ' + v(60, 160));
}

console.log('picture for the model');
{
  const px = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) px.set([i % 4 < 2 ? 255 : 0, i < 8 ? 255 : 0, 51, 255], i * 4); // left red, top green
  const a = new Float32Array(16 * 3);
  toInput(px, 4, 4, a, 0, 4, 4);
  const b = new Float32Array(1 + 4 * 3);
  toInput(px, 4, 4, b, 1, 2, 2);
  check('colours as numbers from 0 to 1', a[0] === 1 && a[1] === 1 && Math.abs(a[2] - 0.2) < 1e-6 && a[9] === 0);
  check('a larger picture is averaged down', b[0] === 0 && b[1] === 1 && b[2] === 1 && b[4] === 0 && b[7] === 1 && b[8] === 0 && Math.abs(b[12] - 0.2) < 1e-6, Array.from(b).join(' '));
}

console.log('does the graphics path show the same picture?');
{
  const w = 32;
  const pic = (f) => Uint8Array.from({ length: w * w * 4 }, (_, i) => f((i >> 2) % w, Math.floor((i >> 2) / w)));
  const seen = (f) => Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, i) => f(((i >> 2) % 16) * 2 + 0.5, Math.floor((i >> 2) / 16) * 2 + 0.5));
  const same16 = (a, b) => compare(a, w, w, b, 16);
  const scene = (x, y) => 30 + 6 * x + (y > 18 ? 25 : 0);
  const same = same16(pic(scene), seen(scene));
  const tone = same16(pic(scene), seen((x, y) => 255 * (scene(x, y) / 255) ** 1.15));
  const turned = same16(pic(scene), seen((x, y) => scene(31 - x, 31 - y)));
  const empty = same16(new Uint8Array(w * w * 4), seen(scene));
  // Fine black and white stripes: scaled down roughly, single points of them are far off.
  const stripes = same16(pic((x) => (x % 2 ? 230 : 20)), Uint8ClampedArray.from({ length: 16 * 16 * 4 }, () => 125));
  check('the same picture passes', same.off < 0.02 && same.tone === 1 && stripes.off < 0.03, JSON.stringify([same, stripes]));
  check('another tone is measured and evened out', tone.off < 0.02 && Math.abs(tone.tone - 1.15) < 0.03, JSON.stringify(tone));
  check('a turned or empty picture does not pass', turned.off > 0.16 && empty.off > 0.16, turned.off.toFixed(3) + ' ' + empty.off.toFixed(3));
}

await startServer();
const browser = await launch();
/** Colour of points of the live picture, and its size. */
const live = (page, points = []) =>
  page.evaluate((points) => {
    const v = window.__cam.live.view;
    const c = v.snapshot();
    const x = c.getContext('2d');
    const d = points.length ? x.getImageData(0, 0, c.width, c.height).data : null;
    const px = points.map(([a, b]) => { const i = (Math.round(b * (c.height - 1)) * c.width + Math.round(a * (c.width - 1))) * 4; return Array.from(d.slice(i, i + 3)); });
    return { w: c.width, h: c.height, px, way: v.way, where: v.source.where, frames: v.frames, masks: v.masks, active: v.active };
  }, points);
/** Fine detail (mean Laplacian) in a part of the live picture, at a third of its size: there the grain against bands does not count. */
const detail = (page, rect) =>
  page.evaluate(([rx, ry, rw, rh]) => {
    const c = window.__cam.live.view.snapshot();
    const w = Math.round((rw * c.width) / 3), h = Math.round((rh * c.height) / 3);
    const s3 = document.createElement('canvas');
    s3.width = w; s3.height = h;
    const x3 = s3.getContext('2d', { willReadFrequently: true });
    x3.imageSmoothingQuality = 'high';
    x3.drawImage(c, rx * c.width, ry * c.height, rw * c.width, rh * c.height, 0, 0, w, h);
    const d = x3.getImageData(0, 0, w, h).data;
    const g = (x, y) => { const i = (y * w + x) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; };
    let s = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) s += Math.abs(4 * g(x, y) - g(x - 1, y) - g(x + 1, y) - g(x, y - 1) - g(x, y + 1));
    return s / ((w - 2) * (h - 2));
  }, rect);
const BG = [0.86, 0.2, 0.12, 0.35]; // the model of the shuttle: full of detail
const FACE = [0.38, 0.14, 0.22, 0.2];
const astronaut = (page) => page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
const blurred = (page, ms = 20000) => page.waitForFunction(() => window.__cam.live && window.__cam.live.view.active && window.__cam.live.view.frames > 25, null, { timeout: ms });
/** The outline of whatever is red, found on the page after a delay: tests need a subject they know exactly. */
const redSource = (page, delay) =>
  page.evaluate((delay) => {
    window.__cam.live.view.use({
      w: 128, h: 128,
      async run(rgba, w, h) {
        await new Promise((r) => setTimeout(r, delay));
        const mask = new Uint8Array(w * h);
        for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4] > 120 && rgba[i * 4 + 1] < 100 ? 255 : 0;
        return { mask, w, h, rgba };
      },
    });
  }, delay);

/** A page showing the astronaut in this mode, with the background already soft. */
const start = async (mode, o) => {
  const page = await open(browser, o);
  await astronaut(page);
  await setMode(page, mode);
  await blurred(page);
  return page;
};
/** Errors on the console, without the ones that taking the graphics context away causes. */
const clean = async (page) => {
  const errs = page.errors.filter((e) => !/CONTEXT_LOST_WEBGL|context was lost|loseContext/i.test(e));
  check('no console errors', errs.length === 0, errs.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0);
};

const preview = async () => {
  console.log('portrait preview');
  const page = await start('portrait', {
    init: () => {
      // What the page does itself: how long each camera frame holds it up, and what it loads.
      window.__work = [];
      const real = HTMLVideoElement.prototype.requestVideoFrameCallback;
      HTMLVideoElement.prototype.requestVideoFrameCallback = function (fn) {
        return real.call(this, (...a) => { const t = performance.now(); fn(...a); window.__work.push(performance.now() - t); });
      };
    },
  });
  await page.waitForTimeout(600);
  let l = await live(page);
  check('drawn by the graphics processor, outline from the worker', l.way === 'gpu' && l.where === 'worker', JSON.stringify(l));
  const bg = await detail(page, BG);
  const face = await detail(page, FACE);
  check('background soft, face sharp', bg < face * 0.3, bg.toFixed(2) + ' / ' + face.toFixed(2));
  await page.evaluate(() => { window.__work.length = 0; });
  const f0 = (await live(page)).frames;
  await page.waitForTimeout(3000);
  const f1 = (await live(page)).frames;
  const work = (await page.evaluate(() => window.__work.slice())).sort((a, b) => a - b);
  console.log('   ' + ((f1 - f0) / 3).toFixed(1) + ' frames a second; on the page', work[work.length >> 1].toFixed(1), 'ms per frame, longest', work[work.length - 1].toFixed(1));
  check('a frame holds the page up for a few milliseconds only', work.length > 20 && work[work.length >> 1] < 12, work[work.length >> 1]);
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /tflite/.test(n)));
  check('the page itself has not loaded the model', loaded.length === 0, loaded.join(' '));

  console.log('back to camera frames after a stall');
  await page.evaluate(() => { const until = performance.now() + 800; while (performance.now() < until); });
  await page.waitForTimeout(300);
  await page.waitForFunction(() => !window.__cam.live.loop.useRaf, null, { timeout: 5000 }).catch(() => {});
  check('one long stall does not leave the picture on a timer', (await page.evaluate(() => window.__cam.live.loop.useRaf)) === false);

  console.log('a subject known exactly: a red disc on green');
  await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 600; c.height = 800;
    const x = c.getContext('2d');
    window.__disc = { x: 300, speed: 0 };
    let dir = 1;
    const paint = () => {
      const d = window.__disc;
      d.x += d.speed * dir;
      if (d.x > 420 || d.x < 180) dir = -dir;
      x.fillStyle = '#10a030';
      x.fillRect(0, 0, 600, 800);
      x.fillStyle = '#0c7a24';
      for (let i = 0; i < 12; i++) x.fillRect(0, i * 70, 600, 30); // something to blur
      x.fillStyle = '#e01818';
      x.beginPath(); x.arc(d.x, 400, 130, 0, 7); x.fill();
      x.fillStyle = '#ff5030';
      for (const [a, b] of [[-60, -50], [50, -30], [-20, 60], [70, 50]]) x.fillRect(d.x + a - 14, 400 + b - 14, 28, 28); // and to recognise
    };
    paint();
    setInterval(paint, 33);
    window.__mock.image = c;
  });
  await redSource(page, 0);
  await page.waitForTimeout(1500);
  // The disc has a radius of 130 of 600: points just outside of it, and inside at the edge.
  const at = (deg, r) => [0.5 + (Math.cos(deg) * r * 130) / 600, 0.5 + (Math.sin(deg) * r * 130) / 800];
  const round = [0, 0.8, 1.6, 2.4, 3.1, 3.9, 4.7, 5.5];
  l = await live(page, [...round.map((a) => at(a, 1.12)), ...round.map((a) => at(a, 0.93))]);
  const outside = l.px.slice(0, 8);
  const inside = l.px.slice(8);
  check('another source can be plugged in', l.active && l.masks > 0, JSON.stringify(l));
  check('no glow of the subject around it', outside.every(([r]) => r < 45), outside.map((c) => c.join(',')).join(' | '));
  check('the subject is whole up to its edge', inside.every(([r, g]) => r > 185 && g < 90), inside.map((c) => c.join(',')).join(' | '));

  console.log('the subject moves, and its outline is late');
  await redSource(page, 60);
  await page.evaluate(() => { window.__disc.speed = 7; });
  await page.waitForTimeout(900);
  const shapes = [];
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(130);
    shapes.push(await page.evaluate(() => {
      const c = window.__cam.live.view.snapshot();
      const row = c.getContext('2d').getImageData(0, c.height >> 1, c.width, 1).data;
      let n = 0;
      for (let i = 0; i < row.length; i += 4) if (row[i] > 150 && row[i + 1] < 110) n++;
      return n / c.width / (260 / 600); // width of the red disc in the picture: 1 = all of it
    }));
  }
  shapes.sort((a, b) => a - b);
  check('the sharp part keeps up with it', shapes[2] > 0.93, shapes.map((v) => v.toFixed(2)).join(' '));

  console.log('the shape of the picture is changed');
  const shaped = await page.evaluate(async () => {
    const { view } = window.__cam.live;
    const seen = [];
    view.draw = function (...a) { const ok = Object.getPrototypeOf(this).draw.apply(this, a); if (ok) seen.push(this.canvas.width + 'x' + this.canvas.height); return ok; };
    for (let i = 0; i < 3; i++) { // 16:9, 1:1 and back to 4:3
      const upTo = seen.length + 4;
      const t0 = performance.now();
      document.querySelector('.ctl[data-id="aspect"]').click();
      while (seen.length < upTo && performance.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 20));
    }
    delete view.draw;
    return [...new Set(seen)];
  });
  check('every frame is drawn in its full size', shaped.length === 3 && shaped.every((v) => Math.min(...v.split('x')) > 500), shaped.join(' '));

  console.log('leaving and coming back');
  const held = () => page.evaluate(() => { const { g } = window.__old.engine; return { textures: g.live.size + g.pool.size + (g.input ? 1 : 0), canvas: g.canvas.width }; });
  await page.evaluate(() => { window.__old = window.__cam.live.view; });
  const before = await held();
  await setMode(page, 'photo');
  const after = await held();
  check('picture memory is given back', before.textures > 2 && before.canvas > 500 && after.textures === 0 && after.canvas <= 2, JSON.stringify([before, after]));
  await astronaut(page);
  await setMode(page, 'portrait');
  await blurred(page);
  check('and it works again on the same canvas', (await live(page)).way === 'gpu' && (await page.evaluate(() => window.__cam.live.view.engine === window.__old.engine)));

  console.log('the graphics context is taken away');
  const canvas = await page.evaluate(() => { const c = document.getElementById('fx'); window.__c = c; c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(); return c.width; });
  await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.canvas !== window.__c && window.__cam.live.view.active, null, { timeout: 15000 }).catch(() => {});
  l = await live(page).catch((e) => ({ error: String(e) }));
  check('the preview goes on with a new one', canvas > 100 && l.way === 'gpu' && l.active === true && (await page.evaluate(() => document.getElementById('fx') === window.__cam.live.view.canvas && !document.getElementById('fx').hidden)), JSON.stringify(l));

  console.log('the person model fails');
  const again = await page.evaluate(async () => {
    const { source } = window.__cam.live.view;
    const first = source.worker;
    const said = await source.run(new Uint8Array(4), 256, 256).then(() => 'nothing', (e) => e.message); // far too small a picture
    const t0 = performance.now();
    while (performance.now() - t0 < 8000 && !(source.worker && source.worker !== first && source.found > 3)) await new Promise((r) => setTimeout(r, 50));
    return { said, another: !!source.worker && source.worker !== first, found: source.found, where: source.where };
  });
  check('it is loaded anew and goes on', again.another && again.where === 'worker' && again.found > 3, JSON.stringify(again));
  await clean(page);
  await page.context().close();
};

const cinematic = async () => {
  console.log('cinematic');
  const page = await start('cinematic', {
    init: () => {
      window.__encoded = 0; // frames of enhanced videos; the recorder has an encoder of its own
      const { encode } = window.VideoEncoder.prototype;
      window.VideoEncoder.prototype.encode = function (...a) { window.__encoded++; return encode.apply(this, a); };
    },
  });
  await page.evaluate(() => { const r = window.__cam.live; r.loop.stop(); r.view.frames = 0; });
  await shutter(page);
  await page.waitForFunction(() => !document.body.classList.contains('arming'), null, { timeout: 9000 }).catch(() => {});
  const early = await page.evaluate(() => ({ session: !!window.__cam.session, toast: document.getElementById('toast').textContent }));
  check('nothing is recorded before the first frame has been drawn', !early.session && /still loading/.test(early.toast), JSON.stringify(early));
  if (early.session) await shutter(page);
  const had = (await records(page)).length;
  await page.evaluate(() => window.__cam.live.loop.start());
  await blurred(page);
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.locator('#still').tap();
  await waitCount(page, had + 1);
  // The phone is turned on its side: what is being recorded keeps its size and goes on.
  const seen = () => page.evaluate(() => { const c = document.getElementById('fx'); const v = document.getElementById('v'); return { size: c.width + 'x' + c.height, frames: window.__cam.live ? window.__cam.live.view.frames : 0, camera: v.videoWidth + 'x' + v.videoHeight }; });
  const was = await seen();
  const turn = () => page.evaluate(() => { const c = window.__mock.current.canvas; [c.width, c.height] = [c.height, c.width]; });
  await turn();
  await page.waitForTimeout(700);
  const turned = await seen();
  await turn();
  await page.waitForTimeout(400);
  check('the recording keeps its size when the phone is turned', turned.camera === '1280x720' && turned.size === '720x1280' && turned.frames > was.frames + 5, JSON.stringify([was, turned]));
  await shutter(page);
  await waitCount(page, had + 2);
  await waitIdle(page);
  let recs = await records(page);
  const still = recs.find((r) => r.type === 'image');
  const clip = recs.find((r) => r.type === 'video');
  const sFace = await patchStats(page, still.id, FACE);
  const sBg = await patchStats(page, still.id, [0.72, 0.03, 0.26, 0.3]);
  check('a photo while recording shows the same soft background', still.w === 720 && still.h === 1280 && sFace.mean > 40 && sBg.sharp < sFace.sharp * 0.3, JSON.stringify([sFace, sBg]));
  const v = await videoProbe(page, clip.id, []);
  check('the recording has its full length and size', clip.mode === 'cinematic' && v.w === 720 && v.h === 1280 && v.duration > 2.4, JSON.stringify(v));

  console.log('a video is being enhanced');
  const enhancer = async (name) => {
    await page.locator('#gal').tap();
    await page.locator('.tile', { has: page.locator('.badge') }).first().tap();
    await page.locator('.enhance').getByRole('button', { name, exact: true }).tap();
  };
  const encoded = (more, ms) => page.waitForFunction((n) => window.__encoded > n, more, { timeout: ms }).then(() => true, () => false);
  await enhancer('Enhance');
  const began = await encoded(0, 60000);
  await page.locator('#viewback').tap();
  await page.locator('#galclose').tap();
  await blurred(page);
  await page.waitForTimeout(1000); // what it had begun may still end
  const pause = await page.evaluate(async () => { const n = window.__encoded; await new Promise((r) => setTimeout(r, 3000)); return [n, window.__encoded]; });
  check('that rests while the effect is on the screen', began && pause[1] - pause[0] < 2, JSON.stringify([began, pause]));
  await setMode(page, 'photo');
  check('and goes on in the other modes', await encoded(pause[1] + 2, 30000));
  await enhancer('Cancel');
  await page.locator('#viewback').tap();
  await page.locator('#galclose').tap();
  await astronaut(page);
  await setMode(page, 'cinematic');
  await blurred(page);

  console.log('the graphics context is taken away for good while recording');
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 10000 });
  await page.waitForTimeout(2500);
  await page.evaluate(() => document.getElementById('fx').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  await page.waitForFunction(() => !window.__cam.session, null, { timeout: 9000 }).catch(() => {});
  check('the controls are free again', await page.evaluate(() => !window.__cam.session && !document.body.classList.contains('recording')));
  await waitCount(page, had + 3).catch(() => {});
  await waitIdle(page, 8000).catch(() => {});
  recs = await records(page);
  const cut = await videoProbe(page, recs[0].id, []);
  check('and what was recorded is there', recs.length === had + 3 && recs[0].mode === 'cinematic' && cut.duration > 1.5 && cut.w === 720, recs.length + ' ' + JSON.stringify(cut));
  await blurred(page).catch(() => {});
  check('the preview is back', await page.evaluate(() => !!window.__cam.live && window.__cam.live.view.active));
  await clean(page);
  await page.context().close();
};

const ways = async () => {
  const variant = async (title, init, route) => {
    console.log(title);
    const p = await open(browser, { init, wait: true });
    if (route) await p.route(route, (r) => r.abort());
    await astronaut(p);
    await setMode(p, 'portrait');
    await blurred(p).catch(() => {});
    await p.waitForTimeout(500);
    const state = await live(p).catch((e) => ({ error: String(e) }));
    const soft = state.error ? null : [await detail(p, BG), await detail(p, FACE)];
    await p.context().close();
    return { ...state, soft, fine: !!soft && soft[0] < soft[1] * 0.35 };
  };
  let r = await variant('no WebGL2', () => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...a) { return type === 'webgl2' ? null : real.call(this, type, ...a); };
  });
  check('the simple way takes over', r.way === '2d' && r.where === 'worker' && r.fine, JSON.stringify(r));
  r = await variant('the graphics path shows a black picture', () => {
    const real = WebGL2RenderingContext.prototype.texImage2D;
    WebGL2RenderingContext.prototype.texImage2D = function (...a) { return a[5] instanceof HTMLVideoElement ? real.call(this, a[0], a[1], a[2], 16, 16, 0, a[3], a[4], new Uint8Array(1024)) : real.apply(this, a); };
  });
  check('that is noticed, and the simple way takes over', r.way === '2d' && r.fine, JSON.stringify(r));
  r = await variant('the worker cannot be loaded', null, '**/live-worker-*.js');
  check('the page finds the outline itself', r.way === 'gpu' && r.where === 'page' && r.fine, JSON.stringify(r));

  console.log('WebGL2 is refused once');
  const page = await start('portrait', {
    init: () => {
      const real = HTMLCanvasElement.prototype.getContext;
      let asked = 0;
      HTMLCanvasElement.prototype.getContext = function (type, ...a) { return type === 'webgl2' && this.id === 'fx' && !asked++ ? null : real.call(this, type, ...a); };
    },
  });
  const first = await page.evaluate(() => window.__cam.live.view.way);
  await setMode(page, 'photo');
  await astronaut(page);
  await setMode(page, 'portrait');
  await blurred(page).catch(() => {});
  const second = await live(page).catch((e) => ({ error: String(e) }));
  check('the next start draws with the graphics processor again', first === '2d' && second.way === 'gpu' && second.active, first + ' ' + JSON.stringify(second));
  await page.context().close();
};

try {
  if (part('preview')) await preview();
  if (part('cinematic')) await cinematic();
  if (part('ways')) await ways();
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
