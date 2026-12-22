// Benchmark: what the app costs and what it delivers, before and after a change.
// A tool for whoever works on the code; it is not part of `npm test`.
//
//   node test/bench.mjs --before <folder> --after <folder>                       every section
//   node test/bench.mjs --before <folder> --after <folder> --only photo,idle     only these
//   node test/bench.mjs <folder> [<folder> ...]                                  any number of copies of the app
//
// A folder is a built copy of the app (index.html, sw.js, assets/, vendor/). Nothing else is asked of it than the
// page, window.__cam and its elements, so old and new versions can be compared. Both get the same simulated phone.
//
//   --out x         figures go to x.json and x.md (default test/out/bench). Sections measured earlier with the
//                   same builds are kept, so the benchmark can be run in pieces.
//   --runs 5        measurements per figure. Shown are the median, the smallest and the largest.
//   --limit 150     seconds after which a section starts no new round
//   --open 100 --first 400 --change 200
//                   the simulated camera, in ms: until getUserMedia answers, from there on counted from the
//                   request until the first picture, and the pause while a running camera changes its size
//   --data <dir>    noisy bursts with a known truth for the quality sections: <dir>/<scene>/f00.png ... gt.png meta.json
//   --keep <dir>    save photos there, to look at them
//   --show x.json   print the tables of an earlier run again, nothing is measured
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { FIX, OUT, launch } from './lib.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => {
  const i = argv.indexOf('--' + name);
  return i < 0 ? d : argv.splice(i, 2)[1];
};
const PORT = Number(process.env.TEST_PORT || opt('port', 8765));
const BASE = `http://127.0.0.1:${PORT}`; // "localhost" would first be tried over IPv6, which takes time
const RUNS = Number(opt('runs', 5));
const LIMIT = Number(opt('limit', 150));
const DATA = path.resolve(opt('data', process.env.BENCH_DATA || path.join(FIX, 'bursts')));
const KEEP = opt('keep', '');
const FILE = path.resolve(opt('out', path.join(OUT, 'bench'))).replace(/\.(json|md)$/, '');
// A report from an iPhone 15 has 356 to 451 ms from getUserMedia to the first picture (WebKit bug 323550). How long a
// running camera takes to change its size is not known; 200 ms is an assumption.
const CAMERA = { open: Number(opt('open', 100)), first: Number(opt('first', 400)), change: Number(opt('change', 200)) };
const NET = { latency: 50, mbit: 20 }; // a good mobile connection, for the first visit
const only = opt('only', '');
const SHOW = opt('show', '');
const builds = [
  ['before', opt('before', '')],
  ['after', opt('after', '')],
  ...argv.filter((a) => !a.startsWith('--')).map((d) => [path.basename(path.resolve(d)), d]),
].filter(([, d]) => d).map(([name, d], i) => {
  const dir = path.resolve(d);
  const { version, rev } = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
  return { name, dir, version, rev, url: `${BASE}/${i}/index.html`, state: undefined };
});
if (!builds.length && !SHOW) {
  console.error('Usage: node test/bench.mjs --before <folder> --after <folder> [--only photo,idle]');
  process.exit(2);
}

// ---------------------------------------------------------------------------------------------
// The simulated phone. These functions run in the browser.

/** In the page, before the app: a camera as iOS Safari has it, and a record of what happens. The pictures come from a worker. */
function simulate(cfg) {
  const now = () => performance.now();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const B = (window.__bench = { marks: [], at: {} });
  const mark = (what, value, t = now()) => B.marks.push([what, t, value]);

  // --- camera
  const lens = new Worker('/camera.js');
  let seq = 0;
  const ask = (worker, m) => new Promise((resolve) => {
    const id = 'a' + ++seq;
    const hear = ({ data }) => {
      if (data.id !== id) return;
      worker.removeEventListener('message', hear);
      resolve(data);
    };
    worker.addEventListener('message', hear);
    worker.postMessage({ ...m, id });
  });
  let fixed = null; // a burst from files has its own size
  B.scene = async (scene) => {
    fixed = (await ask(lens, { t: 'scene', scene })).size;
  };
  const ready = B.scene(cfg.scene);
  B.verdicts = [];
  /** Compare the newest photo with the truth, in a worker of its own while the next one is taken. */
  B.judge = async (set) => {
    const { blob } = await window.__cam.store.latest();
    B.judges = B.judges || new Worker('/camera.js');
    B.verdicts.push(ask(B.judges, { t: 'score', set, blob }));
  };

  const wb = ['manual', 'single-shot', 'continuous'];
  const REAR = { zoom: { min: 0.5, max: 10 }, torch: true, whiteBalanceMode: wb, width: { min: 1, max: 4032 }, height: { min: 1, max: 3024 }, frameRate: { min: 1, max: 60 } };
  const FRONT = { zoom: { min: 1, max: 5 }, whiteBalanceMode: wb, width: { min: 1, max: 3840 }, height: { min: 1, max: 2160 }, frameRate: { min: 1, max: 30 } };
  const ideal = (x, d) => (x == null ? d : typeof x === 'object' ? x.exact ?? x.ideal ?? d : x);
  const devices = [['front-1', 'Front Camera'], ['back-triple', 'Back Triple Camera'], ['back-uw', 'Back Ultra Wide Camera'], ['back-wide', 'Back Camera']];
  const md = navigator.mediaDevices;
  const realGUM = md.getUserMedia.bind(md);
  /** The size and rate this camera gives for a request; the phone is held upright. */
  const fit = (caps, w, h, fps) => {
    if (fixed) return { w: fixed[0], h: fixed[1], fps };
    const k = Math.min(1, caps.width.max / Math.max(w, h), caps.height.max / Math.min(w, h));
    const even = (n) => Math.round((n * k) / 2) * 2;
    return { w: even(Math.min(w, h)), h: even(Math.max(w, h)), fps: Math.min(fps, caps.frameRate.max) };
  };
  md.getUserMedia = async (c) => {
    if (!c.video) return realGUM({ audio: true });
    if (!B.at.asked) B.at.asked = now();
    const v = c.video === true ? {} : c.video;
    const wanted = v.deviceId ? ideal(v.deviceId, '') : '';
    const front = wanted ? wanted.startsWith('front') : ideal(v.facingMode, 'user') === 'user';
    const caps = front ? FRONT : REAR;
    const st = { askW: ideal(v.width, 640), askH: ideal(v.height, 480), zoom: ideal(v.zoom, 1), torch: false, wb: 'continuous' };
    await Promise.all([wait(cfg.open), ready]);
    Object.assign(st, fit(caps, st.askW, st.askH, ideal(v.frameRate, 30)));
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    const id = 's' + ++seq;
    lens.postMessage({ t: 'open', id, w: st.w, h: st.h, fps: st.fps, after: cfg.first - cfg.open, out: track.writable }, [track.writable]);
    track.getCapabilities = () => structuredClone(caps);
    track.getSettings = () => ({ width: st.w, height: st.h, frameRate: st.fps, facingMode: front ? 'user' : 'environment', deviceId: wanted || (front ? 'front-1' : 'back-triple'), zoom: st.zoom, torch: st.torch, whiteBalanceMode: st.wb });
    track.applyConstraints = async (cc) => {
      await wait(15);
      for (const a of (cc && cc.advanced) || []) {
        if ('zoom' in a) st.zoom = a.zoom;
        if ('torch' in a) st.torch = !!a.torch && !!caps.torch;
        if ('whiteBalanceMode' in a) st.wb = a.whiteBalanceMode;
      }
      if (!cc || (cc.width == null && cc.height == null && cc.frameRate == null)) return;
      st.askW = ideal(cc.width, st.askW);
      st.askH = ideal(cc.height, st.askH);
      const next = fit(caps, st.askW, st.askH, ideal(cc.frameRate, st.fps));
      const other = next.w !== st.w || next.h !== st.h;
      Object.assign(st, next);
      lens.postMessage({ t: 'tune', id, ...next, pause: other ? cfg.change : 0 }); // WebKit answers before the pictures change
    };
    const stop = track.stop.bind(track);
    track.stop = () => {
      lens.postMessage({ t: 'stop', id });
      stop();
    };
    Object.defineProperty(track, 'label', { value: front ? 'Front Camera' : 'Back Triple Camera' });
    return new MediaStream([track]);
  };
  md.enumerateDevices = async () => devices.map(([deviceId, label]) => ({ kind: 'videoinput', deviceId, label, groupId: 'g' }));
  const names = ['width', 'height', 'aspectRatio', 'frameRate', 'facingMode', 'deviceId', 'groupId', 'whiteBalanceMode', 'zoom', 'torch', 'backgroundBlur', 'powerEfficient', 'echoCancellation'];
  md.getSupportedConstraints = () => Object.fromEntries(names.map((n) => [n, true])); // what iOS 18 and later answer

  // Safari's toBlob encodes inside the call (HTMLCanvasElement.cpp); Chrome's does it in slices when it is idle.
  if (cfg.safariEncode) {
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      const text = atob(this.toDataURL(type, quality).split(',')[1]);
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
      setTimeout(() => done(new Blob([bytes], { type })), 0);
    };
  }

  // --- what the app does with it
  // The app takes a picture when it reads the live one at (nearly) full size; previews and code scanning read it small.
  const reads = (source, w, h) => {
    if (!source || source.id !== 'v' || w * h < 0.15 * source.videoWidth * source.videoHeight) return;
    mark('read');
    if (B.hold) lens.postMessage({ t: 'go' }); // the burst starts with the picture the app takes first
    B.hold = false;
  };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (source, ...a) {
    draw.call(this, source, ...a);
    if (source.id === 'v') reads(source, a[6] ?? a[2] ?? source.videoWidth, a[7] ?? a[3] ?? source.videoHeight);
  };
  window.VideoFrame = new Proxy(VideoFrame, {
    construct(target, a, self) {
      const frame = Reflect.construct(target, a, self);
      reads(a[0], a[0].videoWidth, a[0].videoHeight);
      return frame;
    },
  });
  const bitmap = window.createImageBitmap.bind(window);
  window.createImageBitmap = (source, ...a) => {
    const r = bitmap(source, ...a);
    if (source.id === 'v') reads(source, source.videoWidth, source.videoHeight);
    return r;
  };

  addEventListener('pointerup', (e) => { mark('tap', 0, e.timeStamp); B.fresh = true; }, true);
  document.addEventListener('DOMContentLoaded', () => {
    if (!$('shutter')) return; // a page with nothing but the camera
    const v = $('v');
    v.requestVideoFrameCallback(() => (B.at.picture = now()));
    new MutationObserver(() => $('shade').classList.contains('blink') && mark('blink')).observe($('shade'), { attributes: true, attributeFilter: ['class'] });
    const look = () => {
      const c = window.__cam;
      if (c && c.camera.live && !c.camera.opening && !c.busy && v.videoWidth && $('start').hidden && B.at.picture) B.at.controls = now();
      else requestAnimationFrame(look);
    };
    look();
  });

  /** Start a record. Every 4 ms: what has changed, and was the page's thread held up in between? */
  B.start = (pictures) => {
    B.marks.length = 0;
    B.hold = true;
    lens.postMessage({ t: 'hold' });
    let last = now();
    let was = {};
    clearInterval(B.beat);
    B.beat = setInterval(() => {
      const t = now();
      if (t - last > 12) mark('gap', t - last - 4, t);
      last = t;
      const c = window.__cam;
      const s = c.store.status();
      const is = { busy: !!c.busy || document.body.classList.contains('busy'), session: !!c.session, jobs: c.jobs, writes: s.pendingWrites, held: s.inMemory, ready: c.camera.live && !c.camera.opening };
      for (const k in is) if (B.fresh || is[k] !== was[k]) mark(k, is[k], t);
      B.fresh = false;
      was = is;
    }, 4);
    const turn = (B.turn = (B.turn || 0) + 1);
    const next = () => $('v').requestVideoFrameCallback(() => { if (B.turn === turn) { mark('picture'); next(); } });
    if (pictures) next();
  };
  /** Pauses of the live picture since the last tap: [end, length] in ms. Pictures come every 33 ms; more than three missing is a pause. */
  B.pauses = () => {
    const tap = B.marks.findLast((m) => m[0] === 'tap');
    const seen = B.marks.filter((m) => m[0] === 'picture').map((m) => m[1]);
    if (!tap) return [];
    return [...seen, now()].map((t, i) => [t - tap[1], t - (seen[i - 1] ?? t)]).filter(([t, ms]) => t > 0 && ms > 130);
  };
  /** Has the live picture been running for a while, long enough after the tap, with the camera ready? */
  B.calm = (ms) => {
    const tap = B.marks.findLast((m) => m[0] === 'tap');
    const c = window.__cam;
    return tap && now() - tap[1] > ms && c.camera.live && !c.camera.opening && !B.pauses().some(([t]) => t > now() - tap[1] - ms);
  };
  /** The canvas with the live effect, if there is one on the screen ("freeze" is a still picture shown during a change). */
  B.effect = () => [...document.querySelectorAll('#finder canvas')].find((c) => !c.hidden && c.offsetWidth > 100 && c.id !== 'freeze');
  B.stop = () => {
    clearInterval(B.beat);
    B.turn++;
    return B.marks;
  };
}

/** The camera itself, in a worker: each picture is made once and handed out again and again, so it costs the app next to nothing. */
function cameraWorker() {
  const SHAKE = [[0, 0], [9, -5], [-6, 8]]; // where the hand points in each picture, in pixels at 12 MP
  const MARGIN = 60; // left out of the comparison with the truth: the pictures of a burst do not show quite the same
  let scene = null; // {n, size, draw}, or a promise of it
  let made = new Map(); // size -> pictures
  const streams = new Map();
  let held = false; // a burst waits at its first picture until the app takes it

  const load = async (url) => createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

  async function prepare(o) {
    if (o.set) {
      const files = [];
      for (let k = 0; k < o.n; k++) files.push(await load(o.set + '/f' + String(k).padStart(2, '0') + '.png'));
      return { n: o.n, size: [files[0].width, files[0].height], draw: (x, w, h, k) => x.drawImage(files[k], 0, 0, w, h) };
    }
    const photo = await load(o.photo);
    const grain = new OffscreenCanvas(512, 512);
    const g = grain.getContext('2d');
    const px = g.createImageData(512, 512);
    let r = 7;
    const random = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < px.data.length; i += 4) {
      for (let c = 0; c < 3; c++) px.data[i + c] = 128 + (random() + random() + random() - 1.5) * o.noise * 2;
      px.data[i + 3] = 255;
    }
    g.putImageData(px, 0, 0);
    return {
      n: o.n || 3,
      draw(x, w, h, k) {
        const s = Math.max(w / photo.width, h / photo.height) * 1.02;
        const d = Math.max(w, h) / 4032;
        x.imageSmoothingQuality = 'high';
        x.drawImage(photo, (w - photo.width * s) / 2 + SHAKE[k][0] * d, (h - photo.height * s) / 2 + SHAKE[k][1] * d, photo.width * s, photo.height * s);
        if (o.dim < 1) {
          x.fillStyle = 'rgba(0,0,0,' + (1 - o.dim) + ')';
          x.fillRect(0, 0, w, h);
        }
        x.globalCompositeOperation = 'overlay';
        x.fillStyle = x.createPattern(grain, 'repeat');
        x.translate(-k * 137, -k * 211);
        x.fillRect(0, 0, w + 512, h + 512);
      },
    };
  }

  /** Video sizes come as YUV in main memory, so that a recorder can use them as they are. Otherwise it would measure Chrome reading them back. */
  function yuv(x, w, h) {
    const { data } = x.getImageData(0, 0, w, h);
    const out = new Uint8Array((w * h * 3) / 2);
    const u = w * h;
    const v = u + u / 4;
    for (let i = 0, p = 0; i < u; i++, p += 4) out[i] = 16.5 + 0.1826 * data[p] + 0.6142 * data[p + 1] + 0.062 * data[p + 2];
    for (let y = 0, i = 0; y < h; y += 2) {
      for (let c = 0; c < w; c += 2, i++) {
        const p = (y * w + c) * 4;
        const q = p + w * 4 + 4; // two of the four pixels are enough here
        const r = (data[p] + data[q]) / 2;
        const g = (data[p + 1] + data[q + 1]) / 2;
        const b = (data[p + 2] + data[q + 2]) / 2;
        out[u + i] = 128.5 - 0.1006 * r - 0.3386 * g + 0.4392 * b;
        out[v + i] = 128.5 + 0.4392 * r - 0.3989 * g - 0.0403 * b;
      }
    }
    return new VideoFrame(out, { format: 'I420', codedWidth: w, codedHeight: h, timestamp: 0, colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } });
  }

  function pictures(w, h) {
    const key = w + 'x' + h;
    if (!made.has(key)) {
      made.set(key, Promise.resolve(scene).then((s) => Array.from({ length: s.n }, (_, k) => {
        const c = new OffscreenCanvas(w, h);
        const x = c.getContext('2d', { alpha: false });
        s.draw(x, w, h, k);
        return w * h > 2.1e6 ? new VideoFrame(c, { timestamp: 0 }) : yuv(x, w, h);
      })));
    }
    return made.get(key);
  }

  function run(s) {
    clearTimeout(s.timer);
    const n = s.pictures.length;
    const k = held ? 0 : s.i++ % Math.max(1, 2 * n - 2); // there and back again: neighbours always differ a little
    s.writer.write(new VideoFrame(s.pictures[k < n ? k : 2 * n - 2 - k], { timestamp: Math.round(performance.now() * 1000) })).catch(() => {});
    s.due = Math.max(s.due + 1000 / s.fps, performance.now() - 50);
    s.timer = setTimeout(run, Math.max(0, s.due - performance.now()), s);
  }

  /** The stream shows nothing new until `at`, then pictures of its present size. */
  async function show(s, at) {
    clearTimeout(s.timer);
    const turn = (s.turn = (s.turn || 0) + 1);
    const list = await pictures(s.w, s.h);
    await new Promise((r) => setTimeout(r, Math.max(0, at - performance.now())));
    if (s.stopped || s.turn !== turn) return;
    s.pictures = list;
    s.due = performance.now();
    run(s);
  }

  const act = {
    async scene({ id, scene: o }) {
      const old = [...made.values()];
      scene = prepare(o);
      made = new Map();
      if (o.ahead) await pictures(...o.ahead); // made before the app asks: they must not add to its times
      const s = await scene;
      held = !!s.size;
      for (const st of streams.values()) {
        if (s.size) [st.w, st.h] = s.size;
        st.i = 0;
        await show(st, 0);
      }
      for (const list of old) (await list).forEach((f) => f.close());
      postMessage({ id, size: s.size || null });
    },
    open(m) {
      const s = { ...m, i: 0, writer: m.out.getWriter() };
      streams.set(m.id, s);
      show(s, performance.now() + m.after);
    },
    tune({ id, w, h, fps, pause }) {
      const s = streams.get(id);
      if (!s) return;
      Object.assign(s, { w, h, fps });
      if (pause || !s.pictures) show(s, performance.now() + pause);
      else {
        s.due = performance.now();
        run(s);
      }
    },
    stop({ id }) {
      const s = streams.get(id);
      if (!s) return;
      s.stopped = true;
      clearTimeout(s.timer);
      streams.delete(id);
    },
    hold() {
      Promise.resolve(scene).then((s) => (held = !!(s && s.size))); // only bursts from files have a beginning
    },
    go() {
      held = false;
      for (const s of streams.values()) s.i = 1;
    },
    async score({ id, blob, set }) { // the other job of this file: see B.judge
      try {
        postMessage({ id, ...(await score(blob, set)) });
      } catch (e) {
        postMessage({ id, error: String(e) });
      }
    },
  };
  onmessage = ({ data }) => act[data.t](data);

  // --- the saved photo against the truth

  async function pixels(source, w, h) {
    const bmp = await createImageBitmap(source, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(w || bmp.width, h || bmp.height);
    const x = c.getContext('2d', { alpha: false, willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, c.width, c.height);
    return { w: c.width, h: c.height, bw: bmp.width, bh: bmp.height, d: x.getImageData(0, 0, c.width, c.height).data };
  }

  /** Gaussian blur of a w x h plane, edges mirrored. */
  function blur(a, w, h, sigma, cut) {
    const r = Math.floor(cut * sigma + 0.5);
    const k = Float32Array.from({ length: r + 1 }, (_, i) => Math.exp((-i * i) / (2 * sigma * sigma)));
    const sum = k.reduce((p, q, i) => p + (i ? 2 : 1) * q, 0);
    const at = (i, n) => (i < 0 ? -i - 1 : i >= n ? 2 * n - 1 - i : i);
    const t = new Float32Array(a.length);
    const o = new Float32Array(a.length);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = k[0] * a[row + x];
        if (x >= r && x < w - r) for (let i = 1; i <= r; i++) s += k[i] * (a[row + x - i] + a[row + x + i]);
        else for (let i = 1; i <= r; i++) s += k[i] * (a[row + at(x - i, w)] + a[row + at(x + i, w)]);
        t[row + x] = s / sum;
      }
    }
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) o[row + x] = k[0] * t[row + x];
      for (let i = 1; i <= r; i++) {
        const p = at(y - i, h) * w;
        const q = at(y + i, h) * w;
        for (let x = 0; x < w; x++) o[row + x] += k[i] * (t[p + x] + t[q + x]);
      }
      for (let x = 0; x < w; x++) o[row + x] /= sum;
    }
    return o;
  }

  /**
   * How close is the photo to what the camera should have seen? A version that merges a burst may line it up with any
   * of its pictures, so the truth is moved to the hand position that fits. A global tone curve is taken out first:
   * brighter or more contrast is a matter of taste, not an error.
   */
  async function score(blob, set) {
    const meta = await (await fetch(set + '/meta.json')).json();
    const T = await pixels(await (await fetch(set + '/gt.png')).blob());
    const { w: W, h: H } = T;
    const P = await pixels(blob, W, H);
    const cx = (W - 1) / 2;
    const cy = (H - 1) / 2;
    const place = (p) => {
      const c = Math.cos((p.roll * Math.PI) / 180);
      const s = Math.sin((p.roll * Math.PI) / 180);
      return (x, y) => [c * (x - cx) - s * (y - cy) + cx + p.dx, s * (x - cx) + c * (y - cy) + cy + p.dy];
    };
    // Which picture of the burst was the photo lined up with?
    let pose = 0;
    let best = -2;
    meta.poses.forEach((p, k) => {
      const to = place(p);
      let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
      for (let y = MARGIN; y < H - MARGIN; y += 5) {
        for (let x = MARGIN; x < W - MARGIN; x += 5) {
          const [u, v] = to(x, y);
          const i = (Math.floor(v) * W + Math.floor(u)) * 4 + 1;
          const fu = u - Math.floor(u);
          const fv = v - Math.floor(v);
          const t = (T.d[i] * (1 - fu) + T.d[i + 4] * fu) * (1 - fv) + (T.d[i + 4 * W] * (1 - fu) + T.d[i + 4 * W + 4] * fu) * fv;
          const q = P.d[(y * W + x) * 4 + 1];
          n++; a += t; b += q; aa += t * t; bb += q * q; ab += t * q;
        }
      }
      const r = (n * ab - a * b) / Math.sqrt((n * aa - a * a) * (n * bb - b * b));
      if (r > best) { best = r; pose = k; }
    });
    const w = Math.min(1280, W - 2 * MARGIN); // the middle, 1.2 MP of it, is enough
    const h = Math.min(960, H - 2 * MARGIN);
    const left = (W - w) >> 1;
    const top = (H - h) >> 1;
    const N = w * h;
    const truth = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
    const to = place(meta.poses[pose]);
    // Six-point Lanczos weights for 64 positions between two pixels.
    const table = Array.from({ length: 65 }, (_, f) => {
      const v = Float32Array.from({ length: 6 }, (_, i) => {
        const x = Math.PI * (i - 2 - f / 64);
        return Math.abs(x) < 1e-6 ? 1 : (3 * Math.sin(x) * Math.sin(x / 3)) / (x * x);
      });
      const sum = v.reduce((p, q) => p + q);
      return v.map((q) => q / sum);
    });
    for (let y = 0, j = 0; y < h; y++) {
      for (let x = 0; x < w; x++, j++) {
        const [u, v] = to(x + left, y + top);
        const iu = Math.floor(u);
        const iv = Math.floor(v);
        const at = (iv * W + iu) * 4;
        if (u === iu && v === iv) {
          for (let c = 0; c < 3; c++) truth[c][j] = T.d[at + c];
          continue;
        }
        const ku = table[Math.round((u - iu) * 64)];
        const kv = table[Math.round((v - iv) * 64)];
        for (let c = 0; c < 3; c++) {
          let s = 0;
          for (let b = 0; b < 6; b++) {
            const row = at + ((b - 2) * W - 2) * 4 + c;
            s += kv[b] * (ku[0] * T.d[row] + ku[1] * T.d[row + 4] + ku[2] * T.d[row + 8] + ku[3] * T.d[row + 12] + ku[4] * T.d[row + 16] + ku[5] * T.d[row + 20]);
          }
          truth[c][j] = s;
        }
      }
    }
    const photo = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
    let raw = 0;
    for (let c = 0; c < 3; c++) {
      const seen = new Float64Array(256);
      const hope = new Float64Array(256);
      for (let y = 0; y < h; y += 3) {
        for (let x = 0; x < w; x += 3) {
          const v = P.d[((y + top) * W + x + left) * 4 + c];
          seen[v]++;
          hope[v] += truth[c][y * w + x];
        }
      }
      // 32 classes with about the same number of pixels; the mean of each gives one point of the curve
      const total = seen.reduce((p, q) => p + q);
      const px = [];
      const py = [];
      let n = 0, a = 0, b = 0;
      for (let v = 0; v < 256; v++) {
        n += seen[v]; a += seen[v] * v; b += hope[v];
        if (n >= total / 32 || (v === 255 && n)) {
          px.push(a / n);
          py.push(Math.max(b / n, py.length ? py[py.length - 1] : 0));
          n = a = b = 0;
        }
      }
      const curve = Float32Array.from({ length: 256 }, (_, v) => {
        if (v <= px[0]) return py[0];
        for (let i = 1; i < px.length; i++) if (v <= px[i]) return py[i - 1] + ((py[i] - py[i - 1]) * (v - px[i - 1])) / (px[i] - px[i - 1]);
        return py[py.length - 1];
      });
      for (let y = 0, j = 0; y < h; y++) {
        for (let x = 0; x < w; x++, j++) {
          const v = P.d[((y + top) * W + x + left) * 4 + c];
          raw += (v - truth[c][j]) ** 2;
          photo[c][j] = curve[v] / 255;
          truth[c][j] /= 255;
        }
      }
    }
    const luma = (p) => p[0].map((r, i) => 0.299 * r + 0.587 * p[1][i] + 0.114 * p[2][i]);
    const psnr = (mse) => 10 * Math.log10(1 / Math.max(1e-12, mse));
    const a = luma(photo);
    const b = luma(truth);
    let sy = 0, sb = 0, sr = 0;
    for (let i = 0; i < N; i++) {
      sy += (a[i] - b[i]) ** 2;
      sb += ((photo[2][i] - a[i] - truth[2][i] + b[i]) / 1.772) ** 2;
      sr += ((photo[0][i] - a[i] - truth[0][i] + b[i]) / 1.402) ** 2;
    }
    const soft = (p) => blur(p, w, h, 1.5, 3.5);
    const ma = soft(a);
    const mb = soft(b);
    const aa = soft(a.map((v) => v * v));
    const bb = soft(b.map((v) => v * v));
    const ab = soft(a.map((v, i) => v * b[i]));
    let ssim = 0;
    for (let i = 0; i < N; i++) {
      const p = ma[i] * mb[i];
      const q = ma[i] * ma[i] + mb[i] * mb[i];
      ssim += ((2 * p + 1e-4) * (2 * (ab[i] - p) + 9e-4)) / ((q + 1e-4) * (aa[i] + bb[i] - q + 9e-4));
    }
    // Fine detail: how much of the truth's is there. Noise: what differs where the truth is flat.
    const la = blur(a, w, h, 1.2, 4);
    const lb = blur(b, w, h, 1.2, 4);
    const act = blur(b.map((v, i) => (v - lb[i]) ** 2), w, h, 3, 4);
    const sorted = act.filter((_, i) => i % 17 === 0).sort();
    const flat = sorted[Math.floor(sorted.length * 0.3)];
    const busy = sorted[Math.floor(sorted.length * 0.8)];
    let num = 0, den = 0, n = 0, d1 = 0, d2 = 0;
    for (let i = 0; i < N; i++) {
      if (act[i] > busy) {
        num += (a[i] - la[i]) * (b[i] - lb[i]);
        den += (b[i] - lb[i]) ** 2;
      } else if (act[i] < flat) {
        const d = a[i] - b[i];
        n++; d1 += d; d2 += d * d;
      }
    }
    return {
      pose, size: P.bw + 'x' + P.bh,
      psnr: psnr(sy / N), colour: (psnr(sb / N) + psnr(sr / N)) / 2, ssim: ssim / N,
      detail: (100 * num) / den, noise: 255 * Math.sqrt(d2 / n - (d1 / n) ** 2), untouched: psnr(raw / (3 * N * 65025)),
    };
  }
}

/** In the page: what the newest recording's file says about itself. */
async function fileFacts() {
  const rec = (await window.__cam.store.all()).find((r) => r.type === 'video');
  const buf = await rec.blob.arrayBuffer();
  const d = new DataView(buf);
  const name = (p) => String.fromCharCode(d.getUint8(p), d.getUint8(p + 1), d.getUint8(p + 2), d.getUint8(p + 3));
  const out = { mime: rec.blob.type, mb: buf.byteLength / 1048576, stored: null, frames: 0, w: rec.w, h: rec.h };
  if (name(4) !== 'ftyp') return out; // not an MP4
  const tracks = new Map();
  let track = null;
  const long = (p, v) => (v ? Number(d.getBigUint64(p)) : d.getUint32(p));
  const walk = (p, end) => {
    while (p + 8 <= end) {
      let size = d.getUint32(p);
      let head = 8;
      if (size === 1) { size = Number(d.getBigUint64(p + 8)); head = 16; }
      if (size === 0) size = end - p;
      if (size < head) return;
      const b = p + head;
      const v = d.getUint8(b);
      const type = name(p + 4);
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf'].includes(type)) walk(b, p + size);
      else if (type === 'mvhd') {
        out.scale = d.getUint32(b + (v ? 20 : 12));
        out.stored = long(b + (v ? 24 : 16), v) / out.scale || null;
      } else if (type === 'mehd') out.stored = out.stored || long(b + 4, v) / out.scale || null;
      else if (type === 'tkhd') tracks.set((out.id = d.getUint32(b + (v ? 20 : 12))), (track = { frames: 0 }));
      else if (type === 'hdlr' && track) track.video = track.video || name(b + 8) === 'vide';
      else if (type === 'stsz' && track) track.frames += d.getUint32(b + 8);
      else if (type === 'tfhd') track = tracks.get(d.getUint32(b + 4));
      else if (type === 'trun' && track) track.frames += d.getUint32(b + 4);
      p += size;
    }
  };
  walk(0, buf.byteLength);
  for (const t of tracks.values()) if (t.video) out.frames += t.frames;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Server: /0/ and /1/ are the builds, /fx/ the fixtures, /syn/ the bursts. Text is compressed, as GitHub Pages does.

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
const roots = { fx: FIX, syn: DATA };
builds.forEach((b, i) => (roots[i] = b.dir));
const packed = new Map();
const server = http.createServer((req, res) => {
  const [, mount, ...rest] = decodeURIComponent(new URL(req.url, 'http://x').pathname).split('/');
  const type = MIME[path.extname(rest.at(-1) || mount)] || 'application/octet-stream';
  let data;
  if (mount === 'camera.js') data = Buffer.from('(' + cameraWorker + ')()');
  else if (mount === 'blank.html') data = Buffer.from('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><video id="v" muted playsinline style="width:100%"></video>');
  else {
    const file = roots[mount] && path.join(roots[mount], ...rest);
    if (file && file.startsWith(roots[mount] + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) data = fs.readFileSync(file);
  }
  if (!data) return res.writeHead(404).end();
  const headers = { 'content-type': type, 'cache-control': 'max-age=600' };
  if (/text|json|wasm|svg/.test(type)) {
    if (!packed.has(req.url)) packed.set(req.url, zlib.gzipSync(data));
    data = packed.get(req.url);
    headers['content-encoding'] = 'gzip';
  }
  res.writeHead(200, { ...headers, 'content-length': data.length }).end(data);
});

// ---------------------------------------------------------------------------------------------
// Driving the app

let browser = null;
let system = null; // DevTools session with the whole browser
const PERSON = { photo: '/fx/astronaut.png', noise: 26, dim: 1, ahead: [3024, 4032] };
const DARK = { ...PERSON, noise: 40, dim: 0.3 };
const STILL = { ...PERSON, n: 1 }; // ready sooner, for measuring the start

async function restart() {
  if (browser) await browser.close();
  browser = await launch(['--force-color-profile=srgb']);
  system = await browser.newBrowserCDPSession();
}

/** One visit to a build on a fresh phone, or on one where the app has been used before (build.state). */
async function visit(build, work, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: o.offline ? 'allow' : 'block', storageState: o.offline ? undefined : build.state });
  try {
    await ctx.addInitScript(simulate, { ...CAMERA, scene: PERSON, ...o.phone });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problem(build, 'page error: ' + e.message));
    page.cdp = await ctx.newCDPSession(page);
    await page.cdp.send('Performance.enable');
    if (o.before) await o.before(page);
    await page.goto(o.url || build.url);
    if (!o.url) await page.waitForFunction(() => window.__bench.at.controls, null, { timeout: 40000, polling: 50 });
    return await work(page);
  } finally {
    await ctx.close();
  }
}

/** Give the app time for what it does after its start. If it has a photo engine, wait until that is ready or has given up. */
async function warm(page) {
  await page.waitForTimeout(2500);
  await page.waitForFunction(() => { const e = window.__cam.engine; return !e || e.ready || (e.why && e.why !== 'not started'); }, null, { timeout: 12000, polling: 100 }).catch(() => {});
  await page.waitForTimeout(500);
}

async function middle(page, selector) {
  const box = await page.locator(selector).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A finger on the screen. It does not ask the page where to go if it knows already. */
async function tap(page, target) {
  const touchPoints = [typeof target === 'string' ? await middle(page, target) : target];
  page.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints }).catch(() => {});
  await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const start = (page, pictures = false) => page.evaluate((p) => window.__bench.start(p), pictures);
const stop = (page) => page.evaluate(() => window.__bench.stop());

/** Everything the app wanted to do with its captures is done: the best version of each is on the disk. */
const idle = (page, ms = 60000) => page.waitForFunction(() => { const c = window.__cam; return !c.busy && !c.session && c.jobs === 0 && c.store.status().pendingWrites === 0; }, null, { timeout: ms, polling: 50 });

async function mode(page, m) {
  await page.locator(`.mode[data-mode="${m}"]`).tap();
  await page.waitForFunction((m) => { const c = window.__cam; return c.state.mode === m && c.camera.live && !c.camera.opening; }, m, { timeout: 20000, polling: 50 });
  await page.waitForTimeout(700);
}

/** The camera with a preview and nothing else. Returns how long the first picture took. */
const openAlone = (page) => page.evaluate(async () => {
  await new Promise((r) => setTimeout(r, 1000));
  const v = document.getElementById('v');
  const t0 = performance.now();
  const seen = new Promise((r) => v.requestVideoFrameCallback(r));
  v.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 4032, height: 3024, frameRate: 30, facingMode: 'environment' } });
  await v.play();
  await seen;
  return performance.now() - t0;
});

const effect = (page) => page.waitForFunction(() => window.__bench.effect(), null, { timeout: 25000, polling: 100 });

/** Take a photo with a real tap; the record of what happened, at least four seconds of it. */
async function photo(page) {
  await start(page);
  await tap(page, '#shutter');
  await page.waitForTimeout(4200);
  await idle(page);
  return stop(page);
}

/** Save the newest photo as a file, to look at it (--keep). */
async function keep(page, name) {
  if (!KEEP) return;
  const text = await page.evaluate(async () => {
    const b = new Uint8Array(await (await window.__cam.store.latest()).blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768));
    return btoa(s);
  });
  fs.mkdirSync(KEEP, { recursive: true });
  fs.writeFileSync(path.join(KEEP, name), Buffer.from(text, 'base64'));
}

/** Moments of a photo, in ms after the finger left the shutter button. */
function moments(marks) {
  const t0 = marks.find((m) => m[0] === 'tap')[1];
  const first = (what, test = () => true) => {
    const m = marks.find((m) => m[0] === what && m[1] >= t0 && test(m[2]));
    return m ? m[1] - t0 : null;
  };
  const last = (what) => Math.max(...marks.filter((m) => m[0] === what && !m[2] && m[1] >= t0).map((m) => m[1] - t0));
  let held = 0;
  let saved = null;
  for (const [what, t, v] of marks) {
    if (what !== 'held') continue;
    if (v > held && t >= t0 && saved == null) saved = t - t0;
    held = v;
  }
  const gaps = marks.filter((m) => m[0] === 'gap' && m[1] >= t0 && m[1] - m[2] < t0 + 4000).map((m) => m[2]);
  return { taken: first('read'), blink: first('blink'), free: first('busy', (v) => !v), saved, done: Math.max(last('jobs'), last('writes')), blocked: Math.max(8, ...gaps) };
}

/** The phone of someone who has used the app before: a few photos taken, choices and experience stored. */
async function used(build) {
  const file = path.join(OUT, 'bench-used-' + build.rev + '.json');
  if (!fs.existsSync(file)) {
    await visit(build, async (page) => {
      await warm(page);
      for (let i = 0; i < 3; i++) {
        await tap(page, '#shutter');
        await page.waitForTimeout(1000);
        await idle(page);
      }
      fs.writeFileSync(file, JSON.stringify(await page.context().storageState()));
    });
  }
  build.state = JSON.parse(fs.readFileSync(file, 'utf8').replace(/http:\/\/127\.0\.0\.1:\d+/g, BASE));
}

// ---------------------------------------------------------------------------------------------
// Processor and memory

async function counters(page) {
  const [{ metrics }, { processInfo }] = await Promise.all([page.cdp.send('Performance.getMetrics'), system.send('SystemInfo.getProcessInfo')]);
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  return { at: m.Timestamp, thread: m.TaskDuration, cpu: new Map(processInfo.map((p) => [p.type + p.id, p.cpuTime])) };
}

/** Processor time per second (ms): the page's main thread, its whole process with all threads, the graphics process. */
async function load(page, seconds) {
  const a = await counters(page);
  await page.waitForTimeout(seconds * 1000);
  const b = await counters(page);
  const s = b.at - a.at;
  const of = (type) => [...b.cpu].filter(([k]) => k.startsWith(type) && a.cpu.has(k)).reduce((n, [k, v]) => n + v - a.cpu.get(k), 0);
  return { thread: ((b.thread - a.thread) / s) * 1000, page: (of('renderer') / s) * 1000, gpu: (of('GPU') / s) * 1000 };
}

/** Pictures per second of the live effect. Reads a few pixels of it back, so it is not done while the load is measured. */
const effectRate = (page) => page.evaluate(async () => {
  const fx = window.__bench.effect();
  if (!fx) return 0;
  const c = document.createElement('canvas');
  c.width = c.height = 24;
  const x = c.getContext('2d', { alpha: false });
  const t0 = performance.now();
  let n = 0;
  let last = '';
  while (performance.now() - t0 < 1500) {
    await new Promise(requestAnimationFrame);
    x.drawImage(fx, 0, 0, fx.width, fx.height, 0, 0, 24, 24);
    const now = x.getImageData(0, 0, 24, 24).data.join();
    if (now !== last) n++;
    last = now;
  }
  return (n * 1000) / (performance.now() - t0);
});

/** Memory of the page's process and of the graphics process with its textures, about seven times a second (Windows only). */
async function memoryWatch() {
  if (process.platform !== 'win32') return null;
  const script = `
    $c = New-Object Diagnostics.PerformanceCounterCategory 'GPU Process Memory'; [void]$c.ReadCategory(); $r = 0; $g = 0
    $std = New-Object IO.StreamReader([Console]::OpenStandardInput()); $in = $std.ReadLineAsync(); [Console]::Out.WriteLine('ready')
    while ($true) {
      if ($in.IsCompleted) { if ($null -eq $in.Result) { exit }; $r, $g = $in.Result -split ' '; $in = $std.ReadLineAsync() }
      if ($g -ne 0) {
        $t = 0; foreach ($i in $c.ReadCategory()['Total Committed'].Values) { if ($i.InstanceName -like "pid_$($g)_*") { $t += $i.RawValue } }
        [Console]::Out.WriteLine('' + (Get-Process -Id $r).PrivateMemorySize64 + ' ' + (Get-Process -Id $g).PrivateMemorySize64 + ' ' + $t)
      }
      Start-Sleep -Milliseconds 120
    }`;
  const ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['pipe', 'pipe', 'ignore'] });
  const w = { samples: [], ready: null, stop: () => ps.stdin.end() };
  let up;
  w.ready = new Promise((resolve, reject) => { up = resolve; setTimeout(() => reject(new Error('the memory counters did not start')), 40000).unref(); });
  let rest = '';
  ps.stdout.on('data', (d) => {
    const lines = (rest + d).split(/\r?\n/);
    rest = lines.pop();
    for (const l of lines) {
      if (l === 'ready') up();
      const v = l.split(' ').map((n) => Number(n) / 1048576);
      if (v.length === 3 && v.every((n) => n >= 0)) w.samples.push({ page: v[0], own: v[1], textures: v[2], gpu: v[1] + v[2] });
    }
  });
  w.look = (page, gpu) => ps.stdin.write(page + ' ' + gpu + '\n');
  return w;
}

// ---------------------------------------------------------------------------------------------
// Sections. rows: name -> unit, with '<' when less is better and '>' when more is. per: measurements per round.

const PHOTO_ROWS = { 'tap to picture in hand': 'ms<', 'tap to blink of the viewfinder': 'ms<', 'tap to controls free': 'ms<', 'tap to photo in the gallery': 'ms<', 'tap to final version on the disk': 'ms<', 'longest block of the page, 4 s after the tap': 'ms<' };
function addPhoto(add, marks) {
  const m = moments(marks);
  add('tap to picture in hand', m.taken);
  add('tap to blink of the viewfinder', m.blink);
  add('tap to controls free', m.free);
  add('tap to photo in the gallery', m.saved);
  add('tap to final version on the disk', m.done);
  add('longest block of the page, 4 s after the tap', m.blocked);
}
const photos = (o) => (build, add) => visit(build, async (page) => {
  await warm(page);
  if (o.mode) await mode(page, o.mode);
  if (o.live) {
    await effect(page).catch(() => problem(build, 'no live effect in ' + o.mode));
    await page.waitForTimeout(1500);
  }
  for (let i = 0; i < 3; i++) addPhoto(add, await photo(page));
  await keep(page, `${build.name}-${o.mode || 'photo'}.jpg`);
}, { phone: o.phone });

const START = { 'camera asked for': 'ms<', 'first picture': 'ms<', 'controls work': 'ms<' };
const VISITS = ['first visit', 'later visit'];
const ALONE = 'for comparison: camera asked for to its first picture, no app';
const begin = (rate) => async (build, add, round) => {
  const put = async (v, page) => {
    const a = await page.evaluate(() => window.__bench.at);
    add(v + ': camera asked for', a.asked);
    add(v + ': first picture', a.picture);
    add(v + ': controls work', a.controls);
  };
  const before = async (page) => {
    await page.cdp.send('Network.enable');
    await page.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: NET.latency, downloadThroughput: (NET.mbit * 1e6) / 8, uploadThroughput: 1e6 });
    if (rate > 1) await page.cdp.send('Emulation.setCPUThrottlingRate', { rate });
  };
  await visit(build, async (page) => {
    await put(VISITS[0], page);
    const f = await page.evaluate(() => [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')].filter((e) => /^\/\d\//.test(new URL(e.name).pathname) && e.responseEnd <= window.__bench.at.controls).map((e) => e.encodedBodySize));
    add('files before the controls work', f.length);
    add('download before the controls work', f.reduce((p, q) => p + q, 0) / 1024);
    await page.waitForFunction(() => navigator.serviceWorker.controller && navigator.serviceWorker.controller.state === 'activated', null, { timeout: 30000, polling: 100 });
    await page.waitForTimeout(300);
    await page.cdp.send('ServiceWorker.enable');
    await page.cdp.send('ServiceWorker.stopAllWorkers');
    await page.goto(build.url);
    await page.waitForFunction(() => window.__bench.at.controls, null, { timeout: 40000, polling: 50 });
    await put(VISITS[1], page);
  }, { offline: true, before, phone: { scene: STILL } });
  if (rate === 1 && round < 3) await visit(build, async (page) => add(ALONE, await openAlone(page)), { url: BASE + '/blank.html', phone: { scene: STILL } });
};
const LOAD = { 'main thread of the page': 'ms/s<', 'whole page, all threads': 'ms/s<', 'graphics process': 'ms/s<' };
const LIVE = [['photo', 'Photo, looking for QR codes'], ['portrait', 'Portrait, live blur'], ['cinematic', 'Cinematic, live blur']];
const VIDEO_ROWS = { 'tap to recording': 'ms<', 'stop to saved': 'ms<', 'pictures in the file': 'per s>', 'length written in the file, error': 's<' };
const VIDEO_NONE = { 'length written in the file, error': 'no length' };
const recordings = (front) => (build, add) => visit(build, async (page) => {
  await page.waitForTimeout(2000);
  await mode(page, 'video');
  if (front) {
    await tap(page, '#flip');
    await page.waitForTimeout(1800);
  }
  for (let i = 0; i < 3; i++) {
    await start(page);
    await tap(page, '#shutter');
    await page.waitForFunction(() => window.__cam.session, null, { timeout: 15000, polling: 20 });
    await page.waitForTimeout(2000);
    await tap(page, '#shutter');
    await page.waitForTimeout(300);
    await idle(page);
    const marks = await stop(page);
    const [t0, t2] = marks.filter((m) => m[0] === 'tap').map((m) => m[1]);
    const t1 = marks.find((m) => m[0] === 'session' && m[2])[1];
    const f = await page.evaluate(fileFacts);
    if (process.env.BENCH_VERBOSE) console.log(build.name, JSON.stringify(f), 'recorded', ((t2 - t1) / 1000).toFixed(2));
    add('tap to recording', t1 - t0);
    add('stop to saved', marks.find((m) => m[0] === 'held' && m[2] > 0 && m[1] >= t2)[1] - t2);
    add('pictures in the file', f.frames ? (f.frames * 1000) / (t2 - t1) : null);
    add('length written in the file, error', f.stored == null ? null : Math.abs(f.stored - (t2 - t1) / 1000));
  }
});
const SCENES = { 'bright day': ['28_day', '376_day'], indoors: ['322_indoor', '367_indoor'], 'dim room': ['322_dim', '65_dim', '367_dim', '28_dim'] };
const NIGHT = { night: ['398_night', '76_night', '158_night'] };
const ALL = 'all bursts';
const QUALITY = { 'difference from the truth (PSNR)': 'dB>', 'likeness (SSIM)': '>', 'noise in flat areas': 'levels<', 'fine detail kept': '%>' };
const each = (names, rows) => Object.fromEntries(names.flatMap((n) => Object.entries(rows).map(([k, u]) => [n + ': ' + k, u])));

const quality = (lights, m) => async (build, add, round) => visit(build, async (page) => {
  await warm(page);
  if (m) await mode(page, m);
  const sets = Object.entries(lights).flatMap(([light, names]) => names.map((name) => [light, name]));
  const taken = sets.filter((_, i) => i % 2 === round % 2); // two rounds for all, so that the versions take turns
  for (const [, name] of taken) {
    const n = JSON.parse(fs.readFileSync(path.join(DATA, name, 'meta.json'), 'utf8')).frames;
    await page.evaluate((s) => window.__bench.scene(s), { set: '/syn/' + name, n });
    await page.waitForTimeout(900);
    await start(page);
    await tap(page, '#shutter');
    await page.waitForTimeout(1500);
    await idle(page);
    await stop(page);
    await page.evaluate((set) => window.__bench.judge(set), '/syn/' + name);
    await keep(page, `${build.name}-${name}.jpg`);
  }
  const verdicts = await page.evaluate(() => Promise.all(window.__bench.verdicts));
  for (const [i, r] of verdicts.entries()) {
    const [light, name] = taken[i];
    if (r.error) throw new Error(r.error);
    if (process.env.BENCH_VERBOSE) console.log(build.name, name, JSON.stringify(r));
    for (const group of [light, ALL]) {
      add(group + ': difference from the truth (PSNR)', r.psnr, name);
      add(group + ': likeness (SSIM)', r.ssim, name);
      add(group + ': noise in flat areas', r.noise, name);
      add(group + ': fine detail kept', r.detail, name);
    }
  }
}, { phone: { scene: { set: '/syn/' + Object.values(lights)[0][0], n: 6 } } });

const SECTIONS = {
  start: {
    title: `Start (first visit over ${NET.mbit} Mbit/s with ${NET.latency} ms round trip; later visits from the service worker, which is stopped before)`,
    rows: { 'files before the controls work': '<', 'download before the controls work': 'KB<', ...each(VISITS, START), [ALONE]: 'ms' },
    fresh: true,
    round: begin(1),
  },
  slowstart: { title: 'Start with a processor four times slower', fresh: true, rows: each(VISITS, START), round: begin(4) },
  photo: { title: 'Photo at 12 MP', per: 3, rows: PHOTO_ROWS, round: photos({}) },
  safari: { title: 'Photo at 12 MP with a toBlob that encodes inside the call, as WebKit does', per: 3, rows: PHOTO_ROWS, round: photos({ phone: { safariEncode: true } }) },
  five: {
    title: 'Five quick taps, 300 ms apart, 12 MP',
    per: 2,
    rows: { 'photos taken': '>', 'first tap to last photo taken': 'ms<', 'first tap to all in the gallery': 'ms<', 'first tap to all final on the disk': 'ms<', 'longest block of the page': 'ms<' },
    round: (build, add) => visit(build, async (page) => {
      await warm(page);
      const button = await middle(page, '#shutter');
      for (let i = 0; i < 2; i++) {
        const before = await page.evaluate(() => window.__cam.store.count());
        await start(page);
        const t0 = Date.now();
        const taps = [];
        for (let k = 0; k < 5; k++) {
          await new Promise((r) => setTimeout(r, Math.max(0, t0 + k * 300 - Date.now())));
          taps.push(tap(page, button)); // whether or not the page has answered the one before
        }
        await Promise.all(taps);
        await page.waitForTimeout(3000);
        await idle(page, 90000);
        const marks = await stop(page);
        const first = marks.find((m) => m[0] === 'tap')[1];
        const n = (await page.evaluate(() => window.__cam.store.count())) - before;
        let held = 0;
        let saved = 0;
        let count = 0;
        for (const [what, t, v] of marks) {
          if (what !== 'held') continue;
          if (v > held && count < n) { count += v - held; saved = t; }
          held = v;
        }
        add('photos taken', n);
        add('first tap to last photo taken', marks.filter((m) => m[0] === 'blink').at(-1)[1] - first);
        add('first tap to all in the gallery', saved - first);
        add('first tap to all final on the disk', moments(marks).done);
        add('longest block of the page', Math.max(8, ...marks.filter((m) => m[0] === 'gap').map((m) => m[2])));
      }
    }),
  },
  portrait: { title: 'Portrait at 12 MP', per: 3, rows: PHOTO_ROWS, round: photos({ mode: 'portrait', live: true }), leave: ['tap to picture in hand'] },
  night: { title: 'Night at 12 MP (the camera changes to 5 pictures per second)', per: 3, rows: PHOTO_ROWS, round: photos({ mode: 'night', phone: { scene: DARK } }) },
  memory: {
    title: 'Memory at the peak, 12 MP (more than before the first photo)',
    rows: { 'at rest: page': 'MB<', 'at rest: graphics': 'MB<', 'one photo: page': '+MB<', 'one photo: graphics': '+MB<', 'five quick taps: page': '+MB<', 'five quick taps: graphics': '+MB<' },
    async round(build, add) {
      this.watch = this.watch || (await memoryWatch());
      if (!this.watch) throw new Error('memory is measured on Windows only');
      await this.watch.ready;
      await visit(build, async (page) => {
        await warm(page);
        const pid = async (type) => (await system.send('SystemInfo.getProcessInfo')).processInfo.filter((p) => p.type === type).sort((a, b) => b.cpuTime - a.cpuTime)[0].id;
        const s = this.watch.samples;
        s.length = 0;
        this.watch.look(await pid('renderer'), await pid('GPU'));
        for (let i = 0; i < 80 && s.length < 6; i++) await page.waitForTimeout(100);
        if (s.length < 6) throw new Error('the memory counters did not answer');
        const mid = (k) => median(s.map((x) => x[k]));
        const most = (k) => Math.max(...s.map((x) => x[k]));
        const rest = { page: mid('page'), gpu: mid('gpu') };
        add('at rest: page', rest.page);
        add('at rest: graphics', rest.gpu);
        const button = await middle(page, '#shutter');
        for (const [name, n] of [['one photo', 1], ['five quick taps', 5]]) {
          s.length = 0;
          for (let k = 0; k < n; k++) {
            tap(page, button).catch(() => {});
            await page.waitForTimeout(300);
          }
          await page.waitForTimeout(1200);
          await idle(page, 90000);
          await page.waitForTimeout(300);
          if (process.env.BENCH_VERBOSE) console.log(build.name, name, s.length + ' samples', JSON.stringify(s.reduce((p, q) => (q.gpu > p.gpu ? q : p))));
          add(name + ': page', most('page') - rest.page);
          add(name + ': graphics', most('gpu') - rest.gpu);
        }
        this.watch.look(0, 0);
      });
    },
    end() {
      if (this.watch) this.watch.stop();
    },
  },
  idle: {
    title: 'While nothing is captured: processor time per second (12 MP live picture at 30 per second)',
    per: 3,
    rows: { ...each(['camera and preview alone, no app', ...LIVE.map((l) => l[1])], LOAD), 'Portrait, live blur: pictures drawn': 'per s>', 'Cinematic, live blur: pictures drawn': 'per s>' },
    async round(build, add, round) {
      const put = (name, l) => { add(name + ': main thread of the page', l.thread); add(name + ': whole page, all threads', l.page); add(name + ': graphics process', l.gpu); };
      if (!round) await visit(build, async (page) => {
        await openAlone(page);
        await page.waitForTimeout(1500);
        for (let i = 0; i < 3; i++) put('camera and preview alone, no app', await load(page, 1));
      }, { url: BASE + '/blank.html' });
      await visit(build, async (page) => {
        await warm(page);
        for (const [m, name] of LIVE) {
          if (m !== 'photo') {
            await mode(page, m);
            await effect(page);
            await page.waitForTimeout(2000);
          }
          for (let i = 0; i < 3; i++) put(name, await load(page, 1));
          if (m !== 'photo') add(name + ': pictures drawn', await effectRate(page));
        }
      });
    },
  },
  switch: {
    title: `Changing mode and camera (the camera needs ${CAMERA.first} ms from being asked for to its first picture, ${CAMERA.change} ms for another size)`,
    per: 3,
    rows: each(['photo to video', 'video to photo', 'front/back'], { 'live picture back': 'ms<', 'controls work': 'ms<' }),
    round: (build, add) => visit(build, async (page) => {
      await page.waitForTimeout(2000);
      for (let i = 0; i < 3; i++) {
        for (const [name, target] of [['photo to video', '.mode[data-mode="video"]'], ['video to photo', '.mode[data-mode="photo"]'], ['front/back', '#flip'], ['front/back', '#flip']]) {
          await start(page, true);
          await page.waitForTimeout(150);
          await tap(page, target);
          const back = await page.waitForFunction(() => window.__bench.calm(700), null, { timeout: 6000, polling: 50 }).catch(() => null);
          const pauses = await page.evaluate(() => window.__bench.pauses());
          const marks = await stop(page);
          if (process.env.BENCH_VERBOSE) console.log(build.name, name, pauses.map((p) => p.map(Math.round).join(' after ')).join(', ') || 'no pause');
          const worst = pauses.reduce((p, q) => (q[1] > p[1] ? q : p), [0, 0]);
          add(name + ': live picture back', back ? worst[0] : null);
          const t0 = marks.findLast((m) => m[0] === 'tap')[1];
          const ready = marks.filter((m) => m[0] === 'ready' && m[1] >= t0);
          add(name + ': controls work', ready.at(-1)[2] ? ready.at(-1)[1] - t0 : null);
        }
      }
    }),
  },
  video: { title: 'Video with the back camera, 1080p, recordings of 2 s', per: 3, rows: VIDEO_ROWS, none: VIDEO_NONE, round: recordings(false) },
  front: { title: 'Video with the front camera, 1080p, recordings of 2 s', per: 3, rows: VIDEO_ROWS, none: VIDEO_NONE, round: recordings(true) },
  quality: { title: 'Picture quality through the whole app: noisy bursts with a known truth, one tap in Photo', data: true, rounds: 2, rows: each([...Object.keys(SCENES), ALL], QUALITY), round: quality(SCENES) },
  darkness: { title: 'Picture quality through the whole app: the same in Night', data: true, rounds: 2, rows: each([ALL], QUALITY), round: quality(NIGHT, 'night') },
};

// ---------------------------------------------------------------------------------------------
// Figures

const median = (v) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const show = (n) => (n == null ? '-' : Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(Math.abs(n) < 1 ? 3 : 2));
let problems = [];
function problem(build, text) {
  const line = build.name + ': ' + text;
  console.log('  ! ' + line);
  if (!problems.includes(line)) problems.push(line);
}

/** Two identical versions differ by chance too. With five measurements a side the rule in table() is fooled in 1 of 20 rows, with three in 1 of 5. */
const ENOUGH = 5;

/** The same burst was played to both versions: compare burst by burst, or the difference between the scenes would hide the change. */
function paired(r, names) {
  const of = (name, set) => median(r.values[name].filter((v, i) => v != null && r.of[name][i] === set));
  const change = [...new Set(r.of[names[0]])].map((set) => [of(names[0], set), of(names[1], set)]).filter(([a, b]) => a != null && b != null).map(([a, b]) => b - a);
  if (!change.length) return '';
  const signed = (n) => (n > 0 ? '+' : '') + show(n);
  const range = ` (${signed(Math.min(...change))} to ${signed(Math.max(...change))})`;
  const good = change.filter((d) => (r.better === '<' ? d < 0 : d > 0)).length;
  const bad = change.filter((d) => (r.better === '<' ? d > 0 : d < 0)).length;
  if (!good && !bad) return 'the same';
  if (good && bad) return `mixed, better in ${good} of ${change.length}` + range;
  return (good ? 'better' : 'worse') + ` in ${good || bad} of ${change.length}` + range;
}

/** One table per section: median (smallest - largest) and, with two builds, what has changed. */
function table(all) {
  const names = all.builds.map((b) => b.name);
  const out = [];
  for (const key of Object.keys(SECTIONS)) {
    const s = all.sections[key];
    if (!s) continue;
    out.push('', '## ' + s.title, '', '| | unit | ' + names.join(' | ') + (names.length === 2 ? ' | change |' : ' |'), '| --- | --- |' + ' --- |'.repeat(names.length + (names.length === 2 ? 1 : 0)));
    for (const [row, r] of Object.entries(s.rows)) {
      const v = names.map((n) => (r.values[n] || []).filter((x) => x != null));
      const cells = v.map((x, i) => {
        const missing = (r.values[names[i]] || []).length - x.length;
        if (!x.length) return missing ? r.none || 'none' : '';
        return `**${show(median(x))}** (${show(Math.min(...x))} - ${show(Math.max(...x))}), ${x.length}x` + (missing ? `, ${missing}x ${r.none || 'none'}` : '');
      });
      if (names.length === 2) {
        let change = '';
        if (r.of) change = paired(r, names);
        else if (v[0].length && v[1].length) {
          const [a, b] = v.map(median);
          const within = (m, x) => m >= Math.min(...x) && m <= Math.max(...x);
          const by = Math.abs(a) > 1e-9 ? ` (${b > a ? '+' : ''}${(((b - a) / Math.abs(a)) * 100).toFixed(0)} %)` : '';
          // A difference counts when neither median lies within the other's spread.
          if (r.better !== '<' && r.better !== '>') change = '';
          else if (Math.min(v[0].length, v[1].length) < ENOUGH) change = 'too few to tell';
          else if (a === b || within(a, v[1]) || within(b, v[0])) change = 'within the spread';
          else change = (r.better === '<' ? b < a : b > a) ? 'better' + by : 'worse' + by;
        }
        cells.push(change);
      }
      out.push(`| ${row} | ${r.unit} | ${cells.join(' | ')} |`);
    }
    for (const p of s.problems) out.push('', '- Problem: ' + p);
    if (s.note) out.push('', '- ' + s.note);
  }
  return out.join('\n');
}

const HEAD = (all) => [
  '# Benchmark of the app',
  '',
  ...all.builds.map((b) => `- ${b.name}: version ${b.version}, build ${b.rev}, ${b.dir.replace(/\\/g, '/')}`),
  `- Machine: ${all.machine}`,
  `- Made with test/bench.mjs, ${all.made}. Figures: median (smallest - largest), number of measurements. "Better" and "worse" only with ${ENOUGH} measurements or more a side, and when neither median lies within the other's spread. Picture quality is compared burst by burst.`,
  '',
  'What could mislead:',
  '- Headless Chrome on a laptop, not Safari on an iPhone. Compare the columns; do not read the figures as times on a phone.',
  '- The camera is simulated: ready pictures from a worker, 30 per second, already in graphics memory. Its delays are parameters' + ` (${all.camera.open} / ${all.camera.first} / ${all.camera.change} ms), not measurements. Focus, exposure and lens changes do not exist.`,
  '- The graphics chip is weak and shares its memory with everything else: whatever runs in WebGL looks slower than on a phone, relative to the rest.',
  '- Chrome encodes toBlob in slices when idle, Safari inside the call. The section "safari" imitates that; in the others the longest block is too kind to a version that uses toBlob on the page.',
  '- Other programs may have been running. The spread shows it; repeat a section that varies a lot.',
  '- Chance: between two identical versions about 1 row in 20 would still say "better" or "worse". Trust a small change only if it comes back in a second run.',
  '- Memory at rest contains the simulated camera (three pictures of 12 MP). The counters are read about seven times a second, so a very short peak can be missed.',
  '- The bursts of the quality sections have 3 MP and a made-up camera noise, and there are few of them: they show what happens to these scenes, not to every photo. The tone curve is taken out before comparing, so brightness and contrast do not count.',
].join('\n');

// ---------------------------------------------------------------------------------------------

if (SHOW) {
  const old = JSON.parse(fs.readFileSync(SHOW, 'utf8'));
  console.log(HEAD(old) + '\n' + table(old));
  process.exit(0);
}
const wanted = only ? only.split(',') : Object.keys(SECTIONS);
for (const w of wanted) {
  if (!SECTIONS[w]) {
    console.error(`No section "${w}". There are: ${Object.keys(SECTIONS).join(', ')}`);
    process.exit(2);
  }
}
let all = { builds: builds.map(({ name, dir, version, rev }) => ({ name, dir, version, rev })), camera: CAMERA, network: NET, sections: {} };
if (fs.existsSync(FILE + '.json')) {
  const old = JSON.parse(fs.readFileSync(FILE + '.json', 'utf8'));
  const same = (a) => JSON.stringify([a.builds.map((b) => [b.name, b.rev]), a.camera]);
  if (same(old) === same(all)) all.sections = old.sections;
  else console.log('Other builds or another camera than in ' + FILE + '.json: starting a new file.');
}
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
let failed = 0;
try {
  for (const name of wanted) {
    const s = SECTIONS[name];
    if (s.data && !fs.existsSync(DATA)) {
      console.log(`${name}: left out, no bursts in ${DATA} (see --data)`);
      continue;
    }
    const t0 = Date.now();
    problems = [];
    const rows = {};
    for (const [row, unit] of Object.entries(s.rows)) {
      if (!(s.leave || []).includes(row)) rows[row] = { unit: unit.replace(/[<>]$/, ''), better: /[<>]$/.test(unit) ? unit.slice(-1) : '', none: s.none && s.none[row], values: Object.fromEntries(builds.map((b) => [b.name, []])) };
    }
    await restart();
    const info = await system.send('SystemInfo.getInfo');
    all.machine = `${os.cpus()[0].model.trim()} (${os.cpus().length} threads), ${Math.round(os.totalmem() / 2 ** 30)} GB, ${(info.gpu.auxAttributes && info.gpu.auxAttributes.glRenderer) || 'unknown graphics'}, Chrome ${browser.version()} headless, ${os.version()}`;
    for (const b of builds) {
      b.state = undefined;
      if (!s.fresh) await used(b);
    }
    await visit(builds[0], () => {}); // the very first page of a browser is slower than all others
    const rounds = s.rounds || Math.ceil(RUNS / (s.per || 1));
    let note = '';
    for (let r = 0; r < rounds; r++) {
      if (r && Date.now() - t0 > LIMIT * 1000) {
        note = `Stopped after ${r} of ${rounds} rounds, the time was up.`;
        break;
      }
      for (const b of builds) {
        try {
          await s.round(b, (row, v, of) => {
            const to = rows[row];
            if (!to) return;
            to.values[b.name].push(v ?? null);
            if (of) ((to.of ||= Object.fromEntries(builds.map((x) => [x.name, []])))[b.name]).push(of);
          }, r);
        } catch (e) {
          failed++;
          problem(b, `round ${r + 1} broke off: ` + String(e.message || e).split('\n')[0]);
        }
      }
    }
    if (s.end) s.end();
    all.sections[name] = { title: s.title, at: new Date().toISOString().slice(0, 16), took: Math.round((Date.now() - t0) / 1000), rows, problems, note };
    all.made = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE + '.json', JSON.stringify(all, null, 1));
    fs.writeFileSync(FILE + '.md', HEAD(all) + '\n' + table(all) + '\n');
    console.log(table({ ...all, sections: { [name]: all.sections[name] } }) + `\n(${all.sections[name].took} s)`);
  }
} finally {
  if (browser) await browser.close();
  server.close();
  server.closeAllConnections();
}
console.log(`\n${FILE}.json and .md written` + (failed ? `, ${failed} round(s) broke off` : ''));
process.exit(failed ? 1 : 0);
