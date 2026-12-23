// Photo engine (src/engine.js and its worker, src/photo/): right pictures, every way it can fail, no leaks.
// Runs on a page of its own with the app's security policy and the simulated camera. A second build of the worker
// has a few lines in front that make the browser misbehave the way iOS can: a lost graphics context, drawing that
// is dropped without an error, an encoder that fails, memory that runs out.
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { startServer, stopServer, launch, check, summary, BASE, MOCK, OUT, REPO } from './h.mjs';

const only = process.argv[2] ? new RegExp(process.argv[2]) : null; // node test/t14.mjs lost   (only matching groups)

const FAULTS = `(() => {
  const f = { draw: true, jpeg: '', error: 0, slow: 0, loseAt: 0 };
  let gl = null, draws = 0, textures = 0, most = 0, frames = 0;
  const P = WebGL2RenderingContext.prototype, C = OffscreenCanvas.prototype, V = VideoFrame.prototype;
  const wrap = (o, name, make) => { const real = o[name]; o[name] = make(real); };
  // From the address of the worker: ?none, a phone without WebGL2 in workers; ?lost, a graphics context that is lost from the start.
  wrap(C, 'getContext', (real) => function (type, o) {
    if (type === 'webgl2' && location.search === '?none') return null;
    const c = real.call(this, type, o);
    if (type === 'webgl2') gl = c;
    if (type === 'webgl2' && location.search === '?lost') c.getExtension('WEBGL_lose_context').loseContext();
    return c;
  });
  wrap(P, 'createTexture', (real) => function () { textures++; most = Math.max(most, textures); return real.call(this); });
  wrap(P, 'deleteTexture', (real) => function (t) { textures--; return real.call(this, t); });
  wrap(P, 'getError', (real) => function () { return f.error || real.call(this); });
  const spin = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };
  wrap(P, 'drawArrays', (real) => function (...a) {
    draws++;
    if (f.loseAt && draws >= f.loseAt) { f.loseAt = 0; this.getExtension('WEBGL_lose_context').loseContext(); }
    if (f.slow) spin(f.slow);
    if (f.draw) real.apply(this, a);
  });
  wrap(P, 'clear', (real) => function (...a) { if (f.draw) real.apply(this, a); });
  wrap(C, 'convertToBlob', (real) => async function (o) {
    if (f.jpeg === 'never') return new Promise(() => {});
    if (f.jpeg === 'error') throw new Error('encoder gave up');
    if (f.jpeg === 'png') return real.call(this, { type: 'image/png' });
    if (f.jpeg === 'tiny') { const c = new OffscreenCanvas(1, 1); c.getContext('2d'); return real.call(c, o); }
    return real.call(this, o);
  });
  wrap(V, 'close', (real) => function () { if (this.format) frames--; real.call(this); });
  addEventListener('message', ({ data }) => { if (data.frame) frames++; });
  const line = new BroadcastChannel('faults');
  line.onmessage = ({ data }) => {
    if (data.set) Object.assign(f, data.set, data.set.loseAt ? { loseAt: draws + data.set.loseAt } : {});
    if (data.lose) gl.getExtension('WEBGL_lose_context').loseContext();
    if (data.crash) setTimeout(() => { throw new Error('crash'); });
    if (data.block) spin(data.block);
    if (data.ask) line.postMessage({ told: { textures, most, frames } });
  };
})();`;

/** Helpers inside the page. */
const LAB = `
import { Engine } from '/app/src/engine.js';
const video = document.querySelector('video');
// Off the screen: while the emulated graphics is busy with a photo, the browser piles up pictures of the preview, gigabytes of them.
video.style.display = 'none';
const line = new BroadcastChannel('faults');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) return false; await wait(15); } return true; };
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
window.lab = {
  Engine, video, wait, until, logs: [],
  told: () => new Promise((r) => { line.onmessage = ({ data }) => r(data.told); line.postMessage({ ask: true }); }),
  fault: (m) => line.postMessage(m),
  /** The same, and wait until the worker has heard of it: messages to it take another way than photos do. */
  set: (set) => { line.postMessage({ set }); return lab.told(); },
  engine(o = {}) {
    if (lab.now) { lab.now.wanted = false; if (lab.now.worker) lab.now.worker.terminate(); }
    lab.logs = [];
    return (lab.now = new Engine({ log: (...a) => lab.logs.push(a.map((x) => (x && typeof x === 'object' && !(x instanceof Error) ? JSON.stringify(x) : String(x))).join(' ')), url: '/app/test/out/' + (o.faults ? 'engine-worker-faults.js' : 'engine-worker.js'), build: 'test', ...o }));
  },
  /** Open the simulated camera. set: what window.__mock should do. */
  async camera({ w = 1280, h = 960, facing = 'environment', ...set } = {}) {
    lab.stop();
    Object.assign(window.__mock, { portrait: true, maxDim: 4032, maxFps: 30, image: null, shake: 0, noise: 0, dim: 1 }, set);
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: w }, height: { ideal: h }, facingMode: facing, frameRate: { ideal: 30 } } });
    await video.play();
    await until(() => video.videoWidth > 2);
    await wait(150);
    return { w: video.videoWidth, h: video.videoHeight };
  },
  stop() { if (video.srcObject) for (const t of video.srcObject.getTracks()) t.stop(); },
  full: () => ({ x: 0, y: 0, w: video.videoWidth, h: video.videoHeight }),
  /** What the page itself sees of the live picture. */
  seen(r = lab.full(), { mirror = false, matrix = null, size = 0 } = {}) {
    const k = size ? size / Math.max(r.w, r.h) : 1;
    const c = canvasOf(Math.round(r.w * k), Math.round(r.h * k));
    const x = c.getContext('2d', { alpha: false, willReadFrequently: true });
    if (mirror) { x.translate(c.width, 0); x.scale(-1, 1); }
    x.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
    if (matrix) {
      const d = x.getImageData(0, 0, c.width, c.height);
      const m = matrix;
      for (let i = 0; i < d.data.length; i += 4) { const [a, b, e] = d.data.subarray(i, i + 3); for (let q = 0; q < 3; q++) d.data[i + q] = m[q * 4] * a + m[q * 4 + 1] * b + m[q * 4 + 2] * e + m[q * 4 + 3]; }
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.putImageData(d, 0, 0);
    }
    return c;
  },
  async pixels(from) {
    const p = from instanceof Blob ? await createImageBitmap(from) : from;
    const c = canvasOf(p.width, p.height);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(p, 0, 0);
    return x.getImageData(0, 0, c.width, c.height);
  },
  /** Mean difference of two pictures, and which shift by a pixel would fit best (0,0 when they lie on each other). */
  diff(a, b, gain = false) {
    const W = Math.min(a.width, b.width), H = Math.min(a.height, b.height);
    const l = (p, x, y) => { const i = (y * p.width + x) * 4; return 0.299 * p.data[i] + 0.587 * p.data[i + 1] + 0.114 * p.data[i + 2]; };
    const at = (dx, dy) => {
      let s = 0, n = 0, sa = 0, sb = 0, ab = 0, aa = 0, bb = 0;
      for (let y = 8; y < H - 8; y += 3) for (let x = 8; x < W - 8; x += 3) {
        // horizontal and vertical slopes: not disturbed by a change of tone
        const u = l(a, x, y), v = l(b, x + dx, y + dy);
        s += Math.abs(u - v); n++; sa += u; sb += v;
        const gu = u - l(a, x + 1, y + 1), gv = v - l(b, x + dx + 1, y + dy + 1);
        ab += gu * gv; aa += gu * gu; bb += gv * gv;
      }
      return { mean: s / n, like: ab / Math.sqrt(aa * bb + 1e-9), a: sa / n, b: sb / n };
    };
    let best = [0, 0], top = -2;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) { const { like } = at(dx, dy); if (like > top) { top = like; best = [dx, dy]; } }
    return { ...at(0, 0), size: a.width + 'x' + a.height === b.width + 'x' + b.height, shift: best.join() };
  },
  rgb: (p, x, y, n = 8) => { const s = [0, 0, 0]; const x0 = Math.round(x * p.width - n / 2), y0 = Math.round(y * p.height - n / 2); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) s[c] += p.data[((y0 + j) * p.width + x0 + i) * 4 + c] / (n * n); return s.map((v) => Math.round(v)); },
  /** Noise (standard deviation) of a flat place. */
  noise(p, x, y, n = 40) { const v = []; const x0 = Math.round(x * p.width), y0 = Math.round(y * p.height); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v.push(p.data[((y0 + j) * p.width + x0 + i) * 4 + 1]); const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); },
  /** A drawn picture as the camera's scene. */
  scene: (w, h, draw) => { const c = canvasOf(w, h); draw(c.getContext('2d'), w, h); return createImageBitmap(c); },
  shoot(o = {}) {
    const { proof = true, ...rest } = o;
    const shot = lab.now.shoot(video, { rect: lab.full(), most: 6, span: 2500, look: 'photo', quality: 0.95, meta: { created: 1700000000123, offsetMinutes: 60 }, ...rest });
    if (shot && proof && rest.look !== 'plain') shot.proof(lab.seen(rest.rect, { mirror: rest.mirror, size: 320 }));
    return shot;
  },
  /** The outcome of a photo as plain data: ok or why not, and how long it took. */
  async end(shot, ms = 30000) {
    if (!shot) return { error: 'refused' };
    const t0 = performance.now();
    const r = await Promise.race([shot.result.catch((e) => ({ error: e.message })), wait(ms).then(() => ({ error: 'nothing within ' + ms + ' ms' }))]);
    return { ...r, ms: Math.round(performance.now() - t0) };
  },
  hide(on) { Object.defineProperty(document, 'hidden', { get: () => on, configurable: true }); },
};
window.labReady = true;`;

const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(fs.readFileSync(path.join(REPO, 'src/index.html'), 'utf8'))[1];
const options = { entryPoints: [path.join(REPO, 'src/photo/worker.js')], bundle: true, format: 'iife', target: ['safari15.4', 'chrome100'], minify: true, logLevel: 'warning' }; // as in build.mjs
await build({ ...options, outfile: path.join(OUT, 'engine-worker.js') });
await build({ ...options, outfile: path.join(OUT, 'engine-worker-faults.js'), banner: { js: FAULTS } });
fs.writeFileSync(path.join(OUT, 'engine-lab.js'), LAB);
fs.writeFileSync(path.join(OUT, 'engine.html'), `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>engine</title><video muted playsinline></video><script type="module" src="engine-lab.js"></script>`);

await startServer();
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
await ctx.addInitScript({ path: MOCK });

/** One group of checks on a fresh page. */
async function group(name, fn) {
  if (only && !only.test(name)) return;
  console.log(name);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => { if (/error|warning/.test(m.type())) page.errors.push(m.text()); if (process.env.VERBOSE) console.log('   [' + m.type() + ']', m.text().slice(0, 200)); });
  page.on('pageerror', (e) => page.errors.push(e.message));
  try {
    await page.goto(BASE + '/app/test/out/engine.html');
    await page.waitForFunction(() => window.labReady, null, { timeout: 15000 });
    await page.evaluate(() => localStorage.clear());
    await fn(page);
  } catch (e) {
    check(name + ': ran to the end', false, String(e.message).split('\n')[0]);
  }
  await page.close();
}
const start = (page, o = {}) => page.evaluate(async (o) => { lab.engine(o); return lab.now.start(); }, o);
const j = JSON.stringify;

await group('pictures', async (page) => {
  check('the engine starts and passes its self test', (await start(page)) === true, j(await page.evaluate(() => lab.logs)));
  // A static scene with detail everywhere: the astronaut, drawn sharp enough for the frame size.
  const r = await page.evaluate(async () => {
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    const out = {};
    const { filterMatrix } = await import('/app/src/frame.js');
    const matrix = filterMatrix('sepia', 0.5);
    for (const portrait of [true, false]) {
      const { w, h } = await lab.camera({ image, portrait });
      lab.now.colour(lab.video);
      await lab.wait(400);
      const mid = (rw, rh) => ({ x: Math.round((w - rw) / 2), y: Math.round((h - rh) / 2), w: rw, h: rh });
      const s = Math.min(w, h);
      const crops = portrait ? { full: mid(w, h), wide: mid(720, 1280), square: mid(s, s), zoomed: mid(701, 935) } : { landscape: mid(w, h), 'landscape zoomed': mid(583, 437) };
      for (const [name, rect] of Object.entries(crops)) {
        for (const look of ['plain', 'photo']) {
          const r = await lab.end(lab.shoot({ rect, look, most: look === 'plain' ? 1 : 3 }));
          const even = { ...rect, x: Math.round(rect.x / 2) * 2, y: Math.round(rect.y / 2) * 2, w: Math.floor(rect.w / 2) * 2, h: Math.floor(rect.h / 2) * 2 }; // whole colour samples
          out[look + ' ' + name] = r.error ? r : { ...lab.diff(await lab.pixels(r.blob), await lab.pixels(lab.seen(even))), w: r.w, h: r.h, thumb: r.thumb && (await createImageBitmap(r.thumb).then((b) => Math.max(b.width, b.height))) };
        }
      }
      if (portrait) {
        for (const look of ['plain', 'photo']) {
          const r = await lab.end(lab.shoot({ look, mirror: true, matrix, most: look === 'plain' ? 1 : 3 }));
          out[look + ' mirrored, with a filter'] = r.error ? r : lab.diff(await lab.pixels(r.blob), await lab.pixels(lab.seen(undefined, { mirror: true, matrix })));
        }
        const p = lab.shoot({ out: 'picture', most: 3 });
        const r = await lab.end(p);
        out['photo as a bitmap'] = r.error ? r : { ...lab.diff(await lab.pixels(r.picture), await lab.pixels(lab.seen())), w: r.w, h: r.h };
      }
    }
    return out;
  });
  for (const [name, d] of Object.entries(r)) {
    const near = name.startsWith('plain') ? 1.6 : 14; // a photo has its own tone, a plain picture does not
    check(name + ': right part, right place', !d.error && d.size && d.shift === '0,0' && d.like > 0.9, j(d));
    check(name + ': right brightness', !d.error && d.mean < near, j(d));
  }
  check('the thumbnail is 360 pixels long', r['photo full'].thumb === 360 && r['plain full'].thumb === 360, j([r['photo full'], r['plain full']]));
  const sky = await page.evaluate(async () => {
    const { filterMatrix } = await import('/app/src/frame.js');
    const pale = await lab.scene(960, 1280, (x, w, h) => { const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgb(110,110,110)'); g.addColorStop(1, 'rgb(250,250,250)'); x.fillStyle = g; x.fillRect(0, 0, w, h); });
    await lab.camera({ image: pale });
    lab.now.colour(lab.video);
    await lab.wait(300);
    const q = await lab.end(lab.shoot({ matrix: filterMatrix('sepia', 1.5), most: 2 }));
    return q.error || q.info.match;
  });
  check('a filter that turns half of the picture white: not taken for another picture', sky > 0.9, j(sky));
});

await group('tones', async (page) => {
  await start(page);
  const r = await page.evaluate(async () => {
    const out = {};
    const steps = [0, 24, 64, 128, 192, 230, 255];
    const card = await lab.scene(960, 1280, (x, w, h) => { steps.forEach((v, i) => { x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(0, (i * h) / steps.length, w, h / steps.length + 1); }); });
    const flat = (v) => lab.scene(960, 1280, (x, w, h) => { x.fillStyle = v; x.fillRect(0, 0, w, h); });
    for (const look of ['photo', 'night', 'plain']) {
      await lab.camera({ image: card });
      lab.now.colour(lab.video);
      await lab.wait(300);
      const p = await lab.end(lab.shoot({ look, most: look === 'plain' ? 1 : 4 }));
      const px = p.error ? null : await lab.pixels(p.blob);
      out[look] = p.error ? p : steps.map((v, i) => lab.rgb(px, 0.5, (i + 0.5) / steps.length)[1]);
      for (const [name, v] of [['black', '#000'], ['white', '#fff'], ['red', '#f00']]) {
        await lab.camera({ image: await flat(v) });
        const q = await lab.end(lab.shoot({ look, most: look === 'plain' ? 1 : 4 }));
        out[look + ' ' + name] = q.error ? q : lab.rgb(await lab.pixels(q.blob), 0.5, 0.5);
      }
    }
    return out;
  });
  for (const look of ['photo', 'night', 'plain']) {
    const v = r[look];
    check(look + ': white stays white, black stays black', !v.error && v[6] >= 252 && v[0] <= 3, j(v));
    check(look + ': tones keep their order', !v.error && v.every((x, i) => i === 0 || x > v[i - 1]), j(v));
    check(look + ': a black, a white and a red wall', Math.max(...(r[look + ' black'].error ? [99] : r[look + ' black'])) <= 3 && Math.min(...(r[look + ' white'].error ? [0] : r[look + ' white'])) >= 252 && r[look + ' red'][0] >= 235 && r[look + ' red'][1] <= 25, j([r[look + ' black'], r[look + ' white'], r[look + ' red']]));
  }
  check('plain: tones as they are', !r.plain.error && r.plain.every((x, i) => Math.abs(x - [0, 24, 64, 128, 192, 230, 255][i]) <= 2), j(r.plain));
});

await group('noise and motion', async (page) => {
  await start(page);
  const r = await page.evaluate(async () => {
    const out = {};
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    // Truth: the same scene without noise. One noisy frame as the page sees it, one frame and six frames through the engine.
    await lab.camera({ image });
    const truth = await lab.pixels(lab.seen());
    const psnr = (p) => { let s = 0; for (let i = 0; i < p.data.length; i++) if (i % 4 !== 3) s += (p.data[i] - truth.data[i]) ** 2; return 10 * Math.log10((255 * 255) / (s / (p.data.length * 0.75))); };
    await lab.camera({ image, noise: 22 });
    lab.now.colour(lab.video);
    await lab.wait(300);
    out.frame = psnr(await lab.pixels(lab.seen()));
    const flatLook = { matrix: null };
    for (const most of [1, 6]) {
      const q = await lab.end(lab.shoot({ most, ...flatLook }));
      out['of ' + most] = q.error ? q : { frames: q.info.frames, psnr: psnr(await lab.pixels(q.blob)), grain: q.info.grain };
    }
    // A hand-held camera, and a bar that moves through the picture.
    await lab.camera({ noise: 14, shake: 3 });
    const s = await lab.end(lab.shoot({ most: 6 }));
    const p = s.error ? null : await lab.pixels(s.blob);
    const one = await lab.pixels(lab.seen());
    if (p) {
      out.noise = [lab.noise(one, 0.45, 0.35), lab.noise(p, 0.45, 0.35)];
      const row = (q) => { let n = 0, y = Math.round(0.915 * q.height); for (let x = 0; x < q.width; x++) { const i = (y * q.width + x) * 4; if (q.data[i] > 200 && q.data[i + 1] > 180 && q.data[i + 2] < 90) n++; } return n / q.width; };
      out.bar = [row(one), row(p)];
      out.frames = s.info.frames;
    } else out.noise = [1, 9];
    return out;
  });
  check('six frames: clearly closer to the truth than the frame itself', r['of 6'].psnr > r.frame + 3, j(r));
  check('a single frame: never further from the truth than the frame itself', r['of 1'].psnr >= r.frame, j(r));
  check('hand-held: less than half of the noise is left', r.noise[1] < 0.5 * r.noise[0], j(r));
  check('something moving keeps its shape', r.bar && Math.abs(r.bar[1] - 0.08) < 0.012, j(r));
});

// A quiet wall, and below it something large that is 260 pixels further in every frame: more than the search reaches.
await group('fast and near', async (page) => {
  await start(page);
  const r = await page.evaluate(async () => {
    const [W, H, STEP, TURN] = [960, 1280, 260, 4680];
    let seed = 7;
    const some = (n) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
    const long = await lab.scene(TURN + W, H, (x, w) => {
      x.fillStyle = 'rgb(150,150,150)';
      x.fillRect(0, 0, w, H);
      for (let i = 0; i < 1500; i++) {
        const v = 110 + some(81);
        x.fillStyle = `rgb(${v},${v},${v})`;
        x.fillRect(some(5600), 320 + some(940), 30 + some(120), 30 + some(120));
      }
    });
    let at = 0;
    await lab.camera({ noise: 9, pan: { image: long, speed: STEP * 30, get x() { return at; }, set x(v) { at = v > TURN ? 0 : Math.round(v); } } });
    lab.now.colour(lab.video);
    await lab.wait(300);
    const shot = lab.shoot({ most: 4, proof: false });
    const before = await lab.pixels(lab.seen());
    const q = await lab.end(shot);
    if (q.error) return q;
    const made = await lab.pixels(q.blob);
    /** How well the edges below the wall agree. */
    const like = (a, b) => {
      let ab = 0, aa = 0, bb = 0;
      for (let y = 340; y < H - 5; y += 5) for (let x = 5; x < W - 5; x += 5) {
        const i = (y * W + x) * 4 + 1, k = i + (W + 1) * 8;
        const u = a.data[i] - a.data[k], v = b.data[i] - b.data[k];
        ab += u * v; aa += u * u; bb += v * v;
      }
      return ab / Math.sqrt(aa * bb);
    };
    // The sharpest of the first frames is the one that counts, so any of the places will do, but only one.
    const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
    const x = c.getContext('2d', { willReadFrequently: true });
    const fits = [];
    for (let to = 0; to <= TURN; to += STEP) { x.drawImage(long, -to, 0); fits.push(+like(x.getImageData(0, 0, W, H), made).toFixed(3)); }
    return { frames: q.info.frames, grain: q.info.grain, fit: Math.max(...fits), fits, wall: [lab.noise(before, 0.45, 0.1), lab.noise(made, 0.45, 0.1)] };
  });
  check('something near flies past: one moment of it, not several on top of each other', !r.error && r.frames > 1 && r.fit > 0.87, j(r));
  check('and the wall behind it is as clean as ever', !r.error && r.wall[1] < 0.3 * r.wall[0], j(r));
});

await group('file', async (page) => {
  await start(page);
  const r = await page.evaluate(async () => {
    await lab.camera({ image: await window.__mock.loadImage('/fx/coffee.png') });
    lab.now.colour(lab.video);
    await lab.wait(300);
    const bytes = async (b) => Array.from(new Uint8Array(await b.arrayBuffer()).subarray(0, 700));
    const out = {};
    for (const look of ['photo', 'plain']) { const q = await lab.end(lab.shoot({ look, most: 2, meta: { created: Date.UTC(2026, 6, 4, 12, 30, 15, 250), offsetMinutes: -210, software: 'Test 1' } })); out[look] = q.error ? q : await bytes(q.blob); }
    const q = await lab.now.encode(lab.seen({ x: 0, y: 0, w: 600, h: 400 }), { quality: 0.9, meta: { created: Date.UTC(2026, 6, 4, 12, 30, 15, 250), offsetMinutes: -210, software: 'Test 1' } }).catch((e) => ({ error: e.message }));
    out.encoded = q.error ? q : await bytes(q.blob);
    out.encodedSize = [q.w, q.h, q.thumb && q.thumb.size > 500];
    return out;
  });
  for (const k of ['photo', 'plain', 'encoded']) check(k + ': the file carries its capture date', Array.isArray(r[k]) && String.fromCharCode(...r[k]).includes('2026:07:04 09:00:15\0') && String.fromCharCode(...r[k]).includes('-03:30\0'), Array.isArray(r[k]) ? '' : j(r[k]));
  check('a canvas is encoded at its size, with a thumbnail', j(r.encodedSize) === '[600,400,true]', j(r.encodedSize));
});

await group('taking frames', async (page) => {
  await start(page, { faults: true });
  const r = await page.evaluate(async () => {
    const out = {};
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    await lab.camera({ image });
    lab.now.colour(lab.video);
    await lab.wait(300);
    const get = async (shot) => { const q = await lab.end(shot); return { error: q.error, w: q.w, h: q.h, frames: q.info && q.info.frames, ms: q.ms, taken: shot ? await shot.taken : -1 }; };
    let s = lab.shoot(); s.stop();
    out.stopped = await get(s);
    s = lab.shoot({ proof: false });
    out.unproven = await get(s);
    // The camera is closed after the first frames; then it opens with another size while frames are being taken.
    s = lab.shoot({ most: 30, least: 30 }); await lab.wait(120); lab.stop();
    out.closed = await get(s);
    await lab.camera({ image });
    s = lab.shoot({ most: 30, least: 30 }); await lab.wait(120);
    const other = lab.camera({ image, w: 640, h: 480 });
    out.resized = await get(s); await other;
    await lab.camera({ image });
    s = lab.shoot({ most: 30, least: 30 }); await lab.wait(120);
    const turned = lab.camera({ image, portrait: false });
    out.turned = await get(s); await turned;
    // The same size from another camera: its frames do not belong to this photo.
    await lab.camera({ image });
    s = lab.shoot({ most: 30, least: 30 }); await lab.wait(120);
    const front = lab.camera({ image, facing: 'user' });
    out.flipped = await get(s); await front;
    out.told = await lab.told();
    out.jobs = lab.now.jobs.size;
    return out;
  });
  check('stop() at once: a photo of one frame', r.stopped.frames === 1 && r.stopped.taken === 1 && !r.stopped.error, j(r.stopped));
  check('nothing to compare with: no waiting for it', !r.unproven.error && r.unproven.ms < 1400, j(r.unproven));
  check('camera closed in the middle: a photo of what was taken', !r.closed.error && r.closed.frames >= 2 && r.closed.w === 960, j(r.closed));
  check('camera opened with another size in the middle', !r.resized.error && r.resized.w === 960 && r.resized.h === 1280 && r.resized.taken < 30, j(r.resized));
  check('phone turned in the middle', !r.turned.error && r.turned.w === 960 && r.turned.h === 1280 && r.turned.taken < 30, j(r.turned));
  check('switched to the front camera in the middle: collecting ends', !r.flipped.error && r.flipped.taken < 12, j(r.flipped));
  check('no camera frame is left open, no job either', r.told.frames === 0 && r.jobs === 0, j([r.told, r.jobs]));
  check('no complaint from the browser', page.errors.length === 0, j(page.errors));
});

await group('several at once', async (page) => {
  await start(page, { faults: true });
  const r = await page.evaluate(async () => {
    const out = {};
    const colour = (v) => lab.scene(960, 1280, (x, w, h) => { x.fillStyle = v; x.fillRect(0, 0, w, h); x.fillStyle = '#888'; for (let i = 0; i < 40; i++) x.fillRect((i * 97) % w, (i * 211) % h, 60, 40); x.fillStyle = v; x.fillRect(w * 0.4, h * 0.4, w * 0.2, h * 0.2); });
    const red = await colour('#a03030');
    const green = await colour('#30a030');
    // Few pictures a second in this group: while the emulated graphics is busy, those that nobody takes pile up in the memory.
    await lab.camera({ image: red, maxFps: 12 });
    lab.now.colour(lab.video);
    await lab.wait(300);
    const a = lab.shoot(); await a.taken;
    window.__mock.image = green; await lab.wait(120);
    const b = lab.shoot(); // while the first one is being merged
    const [p, q] = await Promise.all([lab.end(a), lab.end(b)]);
    out.first = p.error || lab.rgb(await lab.pixels(p.blob), 0.5, 0.5);
    out.second = q.error || lab.rgb(await lab.pixels(q.blob), 0.5, 0.5);
    // Many in a row on a slow phone: each takes a while, none of them hangs.
    lab.now.patience = 2;
    lab.fault({ set: { slow: 12 } });
    const t0 = performance.now();
    const many = [];
    for (let i = 0; i < 4; i++) { const s = lab.shoot({ most: 4, least: 4 }); many.push(s); if (s) await s.taken; }
    out.many = (await Promise.all(many.map((s) => lab.end(s, 60000)))).map((q) => q.error || q.info.frames);
    out.time = Math.round(performance.now() - t0);
    out.slow = await lab.told();
    lab.fault({ set: { slow: 0 } });
    // Merging that cannot keep up: frames must not pile up in memory.
    lab.now.patience = 15;
    await lab.camera({ image: red, w: 4032, h: 3024, maxFps: 5 });
    await lab.wait(300);
    lab.fault({ set: { slow: 25 } });
    const s = lab.shoot({ most: 12, least: 12, span: 4000 });
    out.big = await lab.end(s, 60000).then((q) => q.error || q.info);
    lab.fault({ set: { slow: 0 } });
    await lab.wait(1600);
    out.told = await lab.told();
    return out;
  });
  check('a second photo while the first is merged: each shows its own moment', r.first[0] > 120 && r.first[1] < 90 && r.second[1] > 120 && r.second[0] < 90, j([r.first, r.second]));
  check('a long queue on a slow phone is not taken for a hang', r.time > 3000 && r.many.every((n) => n === 4), j([r.time, r.many]));
  check('frames that wait to be merged stay within limits', r.big.peak > 0 && r.big.peak <= 380, j(r.big));
  check('nothing to do: all textures are given back', r.told.textures === 0, j(r.told));
});

await group('page hidden', async (page) => {
  await start(page, { faults: true });
  const r = await page.evaluate(async () => {
    const out = {};
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    await lab.camera({ image });
    lab.now.colour(lab.video);
    await lab.wait(300);
    lab.fault({ set: { slow: 8 } });
    const s = lab.shoot({ most: 6, least: 6 });
    await s.taken;
    lab.hide(true);
    lab.now.rest(); // as the app does when it goes into the background
    out.left = await lab.end(s, 5000);
    out.mark = JSON.parse(localStorage.getItem('cam.engine.v1')).busy;
    out.refused = lab.shoot() === null;
    lab.fault({ set: { slow: 0 } });
    await lab.wait(700);
    out.told = await lab.told();
    // iOS takes the graphics context away meanwhile, again and again. That is not the engine's fault.
    for (let i = 0; i < 5; i++) {
      lab.hide(true); lab.now.rest();
      lab.fault({ lose: true });
      await lab.until(() => !lab.now.ready, 3000);
      lab.hide(false);
      lab.now.colour(lab.video);
      out['back' + i] = await lab.until(() => lab.now.ready, 8000);
    }
    await lab.wait(300);
    const q = await lab.end(lab.shoot());
    out.after = q.error || q.info.frames;
    return out;
  });
  check('hidden while merging: given up at once', r.left.error && r.left.ms < 300, j(r.left));
  check('hidden: being closed now does not count as a crash', r.mark === false, j(r.mark));
  check('hidden: no new photo is started', r.refused);
  check('hidden: the memory is given back at once', r.told.textures === 0 && r.told.frames === 0, j(r.told));
  check('back again after five lost contexts: the engine still works', [0, 1, 2, 3, 4].every((i) => r['back' + i]) && r.after > 1, j(r));
});

await group('start', async (page) => {
  const r = await page.evaluate(async () => {
    const out = {};
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    await lab.camera({ image });
    // No such file: no exception, no picture, and another try when a camera opens.
    lab.engine({ url: '/app/test/out/missing.js' });
    out.missing = await lab.now.start();
    out.none = lab.shoot(); // tries again, in vain
    await lab.until(() => !lab.now.starting);
    lab.now.url = '/app/test/out/engine-worker.js';
    lab.now.colour(lab.video);
    out.later = await lab.until(() => lab.now.ready, 8000);
    out.trust = [lab.now.trusted];
    for (let i = 0; i < 3; i++) await lab.end(lab.shoot({ most: 2 }));
    out.trust.push(lab.now.trusted);
    // The app is left while the engine tests itself: what comes of it means nothing.
    lab.engine({ faults: true });
    const t = lab.now.start();
    await lab.until(() => lab.now.worker);
    lab.hide(true); lab.now.rest();
    for (let i = 0; i < 40; i++) { lab.fault({ set: { draw: false } }); await lab.wait(20); }
    out.hidden = await Promise.race([t, lab.wait(9000).then(() => 'nothing')]);
    lab.fault({ set: { draw: true } });
    lab.hide(false);
    lab.now.colour(lab.video);
    out.retried = await lab.until(() => lab.now.ready, 8000);
    // Its test fails for real: off, and no endless tries.
    lab.engine({ faults: true });
    const u = lab.now.start();
    for (let i = 0; i < 40; i++) { lab.fault({ set: { draw: false } }); await lab.wait(20); }
    out.broken = await Promise.race([u, lab.wait(9000).then(() => 'nothing')]);
    lab.now.colour(lab.video);
    out.stays = await lab.until(() => lab.now.worker, 600);
    out.why = lab.now.why;
    // The page was killed while merging, twice.
    const mark = (o) => localStorage.setItem('cam.engine.v1', JSON.stringify({ strikes: 0, wins: 3, busy: true, build: 'test', ...o }));
    mark({}); lab.engine();
    out.once = [lab.now.strikes, lab.now.trusted, await lab.now.start()];
    for (let i = 0; i < 10; i++) await lab.end(lab.shoot({ most: 1 }));
    out.forgiven = [lab.now.strikes, lab.now.trusted];
    mark({ strikes: 1 }); lab.engine();
    out.twice = [lab.now.strikes, await lab.now.start()];
    lab.now.forgive();
    out.again = await lab.now.start();
    mark({ strikes: 2, build: 'older' }); lab.engine();
    out.newer = [lab.now.strikes, lab.now.trusted];
    // The first graphics context is lost from the start (WebKit bug 303827). The next worker may get a good one.
    lab.engine({ url: '/app/test/out/engine-worker-faults.js?lost' });
    out.lost = [await lab.now.start(), lab.now.why];
    lab.now.url = '/app/test/out/engine-worker.js';
    lab.now.colour(lab.video);
    out.lost.push(await lab.until(() => lab.now.ready, 8000));
    // No WebGL2 in workers, as on iOS 16. This one last: the page remembers it.
    lab.engine({ url: '/app/test/out/engine-worker-faults.js?none' });
    out.never = [lab.Engine.supported, await lab.now.start(), lab.Engine.supported, await lab.now.start(), lab.now.why];
    return out;
  });
  check('worker file missing: refused politely', r.missing === false && r.none === null, j(r));
  check('worker file missing: tried again when a camera opens', r.later, j(r));
  check('trusted with the only copy after three good photos, not before', j(r.trust) === '[false,true]', j(r.trust));
  check('hidden during the self test: failed, but tried again', r.hidden === false && r.retried, j(r));
  check('self test failed: stays off', r.broken === false && r.stays === false && /self test/.test(r.why), j(r));
  check('killed once while merging: goes on, not trusted; forgotten after nine good photos', j(r.once) === '[1,false,true]' && j(r.forgiven) === '[0,true]', j([r.once, r.forgiven]));
  check('killed twice: off, until it is switched on again', j(r.twice) === '[2,false]' && r.again === true, j([r.twice, r.again]));
  check('a new version starts without a record', j(r.newer) === '[0,false]', j(r.newer));
  check('graphics context lost from the start: said so, and tried again', j(r.lost) === '[false,"graphics context lost",true]', j(r.lost));
  check('a phone without WebGL2 in workers: not offered any more', j(r.never) === '[true,false,false,false,"no WebGL2"]', j(r.never));
});

await group('lost context, hang, crash', async (page) => {
  await start(page, { faults: true });
  const r = await page.evaluate(async () => {
    const out = {};
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    await lab.camera({ image });
    lab.now.colour(lab.video);
    await lab.wait(300);
    lab.now.patience = 3;
    const back = async (name, shot, ms = 9000) => {
      const q = await lab.end(shot, ms);
      const ready = await lab.until(() => lab.now.ready, 9000);
      await lab.wait(350);
      const p = await lab.end(lab.shoot({ most: 3 }));
      out[name] = { error: q.error, ms: q.ms, ready, after: p.error || p.info.frames };
    };
    lab.fault({ set: { loseAt: 45 } });
    await back('lost while merging', lab.shoot());
    lab.fault({ lose: true });
    await lab.wait(200);
    out.idle = { shot: !!lab.shoot(), ready: await lab.until(() => lab.now.ready, 9000) };
    await lab.wait(350);
    const s = lab.shoot(); await lab.wait(60);
    lab.fault({ block: 7000 });
    await back('hang', s);
    const t = lab.shoot(); await lab.wait(60);
    lab.fault({ crash: true });
    await back('crash', t);
    lab.fault({ set: { jpeg: 'never' } });
    await back('the encoder never answers', lab.shoot());
    return out;
  });
  for (const [name, limit] of [['lost while merging', 3000], ['hang', 6000], ['crash', 3000], ['the encoder never answers', 9000]]) {
    const q = r[name];
    check(name + ': the photo fails in time, the next one works', q.error && q.error !== 'refused' && !/nothing within/.test(q.error) && q.ms < limit && q.ready && q.after >= 2, j(q));
  }
  check('lost while idle: back for the next photo', r.idle.ready, j(r.idle));
});

await group('wrong without an error', async (page) => {
  await start(page, { faults: true });
  const r = await page.evaluate(async () => {
    const out = {};
    const image = await window.__mock.loadImage('/fx/astronaut.png');
    await lab.camera({ image });
    const ready = async () => { await lab.until(() => lab.now.ready, 9000); lab.now.colour(lab.video); await lab.wait(350); };
    await ready();
    for (const look of ['photo', 'plain']) {
      const o = { look, most: look === 'plain' ? 1 : 4 };
      // Work from the background: nothing is drawn, and nobody says so. Without a page copy to compare with, too.
      for (const proof of [true, false]) {
        const s = lab.shoot({ ...o, proof });
        if (look === 'photo') await s.taken;
        lab.fault({ set: { draw: false } });
        const q = await lab.end(s, 12000);
        out[look + (proof ? '' : ' without proof') + ', drawing dropped'] = q.error || (look === 'plain' ? 'too late' : 'a picture');
        lab.fault({ set: { draw: true } });
        await ready();
      }
      for (const jpeg of ['tiny', 'png', 'error']) {
        await lab.set({ jpeg });
        const q = await lab.end(lab.shoot(o), 12000);
        out[look + ', encoder: ' + jpeg] = q.error || 'a picture of ' + q.blob.size + ' bytes';
        await lab.set({ jpeg: '' });
      }
      await lab.set({ error: 0x0505 });
      const q = await lab.end(lab.shoot(o), 12000);
      out[look + ', out of memory'] = q.error || 'a picture';
      lab.fault({ set: { error: 0 } });
      await ready();
      const p = await lab.end(lab.shoot(o));
      out[look + ' afterwards'] = p.error ? p.error : 'fine';
    }
    // Drawing dropped before a plain picture is taken, as for a burst that goes on into the background.
    await lab.set({ draw: false });
    const q = await lab.end(lab.shoot({ look: 'plain', most: 1 }), 12000);
    out['plain, drawing dropped before'] = q.error || 'a picture';
    lab.fault({ set: { draw: true } });
    await ready();
    // Something else than the page saw.
    const s = lab.shoot({ proof: false, most: 3 });
    s.proof(await (async () => { const c = document.createElement('canvas'); c.width = 240; c.height = 320; const x = c.getContext('2d'); for (let i = 0; i < 80; i++) { x.fillStyle = i % 2 ? '#fff' : '#000'; x.fillRect((i % 8) * 30, Math.floor(i / 8) * 32, 30, 32); } return c; })());
    const w = await lab.end(s);
    out['another picture'] = w.error || 'a picture';
    return out;
  });
  for (const [name, v] of Object.entries(r)) {
    if (/afterwards/.test(name)) check(name + ': works again', v === 'fine', v);
    else if (/png$/.test(name)) check(name + ': a photo all the same (WebKit bug 335617)', /^a picture/.test(v), v);
    else check(name + ': no photo rather than a wrong one', !/^a picture/.test(v), v);
  }
});

await group('burst', async (page) => {
  await start(page, { faults: true });
  const r = await page.evaluate(async () => {
    const out = {};
    await lab.camera({ w: 1280, h: 960 });
    out.unknown = lab.shoot({ look: 'plain', most: 1 }) === null; // the camera's frames have not been looked at yet
    lab.now.colour(lab.video);
    await lab.until(() => lab.now.upright, 3000);
    const t0 = performance.now();
    const shots = [];
    const seen = [];
    let hand = 0;
    for (let i = 0; i < 10; i++) {
      const t = performance.now();
      const s = lab.shoot({ look: 'plain', most: 1, quality: 0.9 });
      hand = Math.max(hand, performance.now() - t);
      shots.push(s); seen.push(window.__mock.current.st.frame);
      if (s) await s.taken;
      await lab.wait(100);
    }
    const done = await Promise.all(shots.map((s) => lab.end(s)));
    out.time = Math.round(performance.now() - t0);
    out.hand = +hand.toFixed(1);
    out.ok = done.filter((d) => d.blob && d.w === 960 && d.h === 1280 && d.thumb).length;
    // the yellow bar moves on from shot to shot
    out.bars = [];
    for (const d of done) { if (!d.blob) continue; const p = await lab.pixels(d.blob); const y = Math.round(0.915 * p.height); let s = 0, n = 0; for (let x = 0; x < p.width; x++) { const i = (y * p.width + x) * 4; if (p.data[i] > 200 && p.data[i + 1] > 180 && p.data[i + 2] < 90) { s += x; n++; } } out.bars.push(Math.round(s / n)); }
    // The phone is turned: frames of this size have not been seen yet. The engine finds out by itself.
    await lab.camera({ w: 1280, h: 960, portrait: false });
    const first = lab.shoot({ look: 'plain', most: 1 });
    await lab.until(() => lab.now.upright === '1280x960', 3000);
    const second = await lab.end(lab.shoot({ look: 'plain', most: 1 }));
    out.turned = [first === null, second.w, second.h];
    await lab.wait(1500);
    out.told = await lab.told();
    return out;
  });
  check('burst: goes on after the phone has been turned', j(r.turned) === '[true,1280,960]', j(r.turned));
  check('plain pictures only from a camera whose frames are known to be upright', r.unknown);
  check('burst: ten pictures from ten moments, in order', r.ok === 10 && r.bars.every((x, i) => i === 0 || x > r.bars[i - 1]), j(r));
  check('burst: handing over a frame takes the page next to no time', r.hand < 30, j(r.hand));
  check('burst: nothing is left behind', r.told.frames === 0 && r.told.textures === 0, j(r.told));
});

await browser.close();
stopServer();
const { passes, failures } = summary();
console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
