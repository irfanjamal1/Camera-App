// Darkroom worker: everything that takes time after the shutter happens here, off the page's thread.
// Merging and finishing on the graphics processor, JPEG encoding, capture date, thumbnail.
//
// Page -> worker: {t: 'start'} {t: 'open', id, ...job} {t: 'frame', id, frame} {t: 'proof', id, coming | picture} {t: 'close', id}
//                 {t: 'drop', id} {t: 'encode', id, picture, quality, meta} {t: 'colour', frame, w, h, seen, known} {t: 'rest'}
// Worker -> page: {t: 'ready', ok, why, lost, ms, max} {t: 'took', id, n} {t: 'want', id, n} {t: 'step', id}
//                 {t: 'done', id, blob | picture, thumb, w, h, info} {t: 'failed', id, why} {t: 'lost', why} {t: 'colour', gamma, size, off, why}
//
// Every frame is answered with 'took'. 'lost' ends this worker: the page starts a new one.

import { Gpu } from './gl.js';
import { Burst, compileBurst } from './burst.js';
import { LOOKS, compileFinish, finish, plain, seen as asSeen } from './finish.js';
import { jpegSize, withExif } from './exif.js';

const PICK = 3; // the sharpest of the first few frames becomes the reference
const THUMB = 360;
const WAITING = 120e6; // bytes of frames that wait to be merged, all photos together: then the camera has to wait
const REST_MS = 1000; // memory is given back after this long without work

/** @type {Gpu | null} */
let g = null;
let gone = false; // the graphics context is lost: this worker is finished
/** @type {Map<number, object>} */
const jobs = new Map();
let chain = Promise.resolve(); // merges are done one after another
let encodes = Promise.resolve(); // ready pictures do not wait for those
let checked = ''; // size of the camera frames that have been seen to arrive upright
const answers = []; // 'took' messages that are held back
let hidden = false; // the page is in the background
let idle = 0;

const why = (e) => String((e && e.message) || e).slice(0, 300);

/** Only a new worker starts clean. */
function lost(e) {
  if (gone) return;
  gone = true;
  postMessage({ t: 'lost', why: why(e) });
}

const handlers = {
  async start() {
    try {
      const canvas = new OffscreenCanvas(1, 1);
      canvas.addEventListener('webglcontextlost', () => lost('graphics context lost'));
      g = new Gpu(canvas);
      compileBurst(g);
      compileFinish(g);
      g.compile('size', SIZE);
      await g.ready();
      const t0 = performance.now();
      await selfTest();
      postMessage({ t: 'ready', ok: true, ms: Math.round(performance.now() - t0), max: g.maxSize });
    } catch (e) {
      gone = true;
      postMessage({ t: 'ready', ok: false, why: why(e), lost: !!g && g.lost });
    }
  },

  open(o) {
    hidden = false;
    const job = { ...o, rect: whole(o.rect, o.w, o.h), parts: [], got: 0, wake() {} };
    jobs.set(o.id, job);
    if (o.look === 'plain') run(job);
    else chain = chain.then(() => run(job));
  },

  frame({ id, frame }) {
    const job = jobs.get(id);
    try {
      if (!job || job.closed || gone) return;
      if (job.look === 'plain') job.picture = single(job, frame);
      else {
        if (!job.burst) job.burst = new Burst(g, job);
        job.parts.push(job.burst.split(frame));
        if (!job.size) job.size = turned(job);
      }
    } catch (e) {
      if (g.lost || e.fatal) lost(e);
      else job.bad = e; // the next frame may do
    } finally {
      frame.close(); // camera buffers are few; the parts are ours
      answers.push({ t: 'took', id, n: job ? ++job.got : 0 });
      answer();
      if (job) job.wake();
    }
  },

  proof({ id, coming, picture = null }) {
    const job = jobs.get(id);
    if (job && !job.dropped) {
      job.waiting = !!coming;
      job.proof = picture;
      job.wake();
    } else if (picture) picture.close();
  },

  close({ id }) {
    const job = jobs.get(id);
    if (!job) return;
    job.closed = true;
    job.wake();
  },

  drop({ id }) {
    const job = jobs.get(id);
    if (!job) return;
    job.dropped = job.closed = true;
    job.wake();
  },

  /** Encode a finished picture; nothing here needs WebGL. */
  encode(o) {
    encodes = encodes.then(async () => {
      try {
        const { width: w, height: h } = o.picture;
        const c = new OffscreenCanvas(w, h);
        c.getContext('2d', { alpha: false }).drawImage(o.picture, 0, 0);
        o.picture.close();
        const [blob, thumb] = await Promise.all([jpeg(c, w, h, o), tiny(small(c, w, h))]);
        c.width = c.height = 1;
        postMessage({ t: 'done', id: o.id, blob, thumb, w, h, info: {} });
      } catch (e) {
        postMessage({ t: 'failed', id: o.id, why: why(e) });
      }
    });
  },

  /** Do this camera's frames arrive upright, and how does the page show their values? `seen` is the same frame as the page drew it, very small. */
  async colour({ frame, w, h, seen, known }) {
    const reply = { t: 'colour' };
    hidden = false;
    try {
      if (gone) return;
      const from = g.upload(frame, w, h);
      const size = turned({ w, h });
      const t = g.texture(seen.w, seen.h, 'rgba8', true);
      g.pass(compileFinish(g).mean, t, { u_t: from, u_size: [t.w, t.h] });
      const px = await g.read(t);
      g.free(t);
      Object.assign(reply, fitCurve(px, seen.px, known));
      await Promise.all([size, g.settled()]);
      reply.size = w + 'x' + h;
    } catch (e) {
      if (g.lost || e.fatal) return lost(e);
      reply.why = why(e);
    } finally {
      frame.close();
      rest();
    }
    postMessage(reply);
  },

  rest() {
    hidden = true;
    rest();
  },
};

onmessage = ({ data }) => handlers[data.t](data);

/** Tell the page that its frames have been taken over. While many wait to be merged, the answer waits too, and with it the camera. */
function answer() {
  let bytes = 0;
  for (const job of jobs.values()) for (const part of job.parts) bytes += part.bytes;
  if (bytes < WAITING) for (const m of answers.splice(0)) postMessage(m);
}

/** Without work, hold no memory. In the background there is no waiting: timers may not come any more. */
function rest(now = hidden) {
  clearTimeout(idle);
  if (jobs.size || gone || !g) return;
  if (now) g.reset();
  else idle = setTimeout(() => rest(true), REST_MS);
}

/** The part to keep, in whole pixels and on the grid of the camera's colour samples (every second pixel). */
function whole(r, w, h) {
  const size = (v, all) => Math.max(2, Math.min(Math.floor(v / 2), all >> 1) * 2);
  const W = size(r.w, w);
  const H = size(r.h, h);
  const place = (v, room) => Math.max(0, Math.min(Math.round(v / 2) * 2, room & ~1));
  return { x: place(r.x, w - W), y: place(r.y, h - H), w: W, h: H };
}

/** Rejects when the frame just uploaded is not as large as the page sees it: then it lies on its side. Looked at once per size. */
function turned({ w, h }) {
  if (checked === w + 'x' + h) return Promise.resolve();
  const t = g.texture(1, 1, 'rgba8', true);
  g.pass(g.compile('size', SIZE), t, { u_src: g.input });
  const seen = g.read(t).then((s) => {
    g.free(t);
    if (s[0] * 256 + s[1] !== w || s[2] * 256 + s[3] !== h) throw new Error('camera frames arrive turned');
    checked = w + 'x' + h;
  });
  seen.catch(() => {}); // whoever waits for it hears about it
  return seen;
}

const dropped = new Error('nobody wants this photo any more');

/** Resolves when `test` holds; throws when the photo has been given up. */
async function until(job, test) {
  for (;;) {
    if (job.dropped) throw dropped;
    if (gone || test()) return;
    await new Promise((resolve) => { job.wake = resolve; });
  }
}

async function run(job) {
  try {
    if (job.look === 'plain') {
      await until(job, () => job.picture || job.closed);
      if (!job.picture) throw job.bad || new Error('no frame arrived');
    } else await develop(job);
    await deliver(job, await job.picture);
  } catch (e) {
    if (g.lost || e.fatal) lost(e);
    else if (e !== dropped) postMessage({ t: 'failed', id: job.id, why: why(e) });
  } finally {
    jobs.delete(job.id);
    if (job.proof) job.proof.close();
    if (job.burst && !gone) {
      job.parts.forEach((part) => job.burst.drop(part));
      job.burst.release();
    }
    answer();
    rest();
  }
}

/** Merge the frames as they come in, then finish the picture. */
async function develop(job) {
  const t0 = performance.now();
  const pick = Math.min(PICK, job.most);
  await until(job, () => job.parts.length >= pick || job.closed);
  if (!job.parts.length) throw job.bad || new Error('no frame arrived');
  await job.size;
  const b = job.burst;
  const take = (i) => job.parts.splice(i, 1)[0];
  b.begin(take(job.parts.length > 1 ? await b.sharpest(job.parts.slice(0, pick)) : 0));
  for (;;) {
    answer();
    await until(job, () => job.parts.length || job.closed);
    if (!job.parts.length) break;
    await b.add(take(0));
    await g.done(); // one frame at a time, so that new ones get their turn
    postMessage({ t: 'step', id: job.id });
    if (b.used === 2) {
      // Two frames tell how noisy the scene is: bright scenes need few frames, dark ones all of them.
      const n = Math.max(job.least, Math.min(job.most, Math.ceil((b.grain / 1.6) ** 2)));
      postMessage({ t: 'want', id: job.id, n });
    }
  }
  const m = b.result();
  const merged = performance.now();
  g.trim(); // finishing needs other sizes
  g.dropInput();
  const { gain } = await finish(g, m, {
    look: LOOKS[job.look] || LOOKS.photo,
    matrix: job.matrix,
    mirror: job.mirror,
    check: () => { if (job.dropped) throw dropped; },
    show: () => { job.picture = save(job); },
  });
  job.info = { frames: b.used, best: b.best || 0, grain: +b.grain.toFixed(1), gain: +gain.toFixed(2), merge: Math.round(merged - t0), finish: Math.round(performance.now() - merged) };
  postMessage({ t: 'step', id: job.id });
}

/** One frame, cropped, mirrored and with its colour filter: drawn and read out before this returns. */
function single(job, frame) {
  plain(g, frame, job);
  const size = turned(job);
  frame.close();
  return Promise.all([save(job), size]).then(([out]) => out);
}

/** Read the picture out of the canvas, which holds it only until this task ends, and make sure that it is one. */
async function save(job) {
  const t0 = performance.now();
  const { w, h } = job.rect;
  // The file takes several times the memory of the picture: make room.
  g.trim();
  g.dropInput();
  const preview = small(g.canvas, w, h);
  const picture = job.out === 'picture' ? g.canvas.transferToImageBitmap() : null;
  try {
    const [blob, thumb] = await Promise.all([picture ? undefined : jpeg(g.canvas, w, h, job), picture ? undefined : tiny(preview), g.settled()]);
    return { w, h, blob, thumb, picture, preview, encode: Math.round(performance.now() - t0) };
  } catch (e) {
    if (picture) picture.close();
    throw e;
  }
}

/** Hand the photo over, after a last look at it. */
async function deliver(job, { preview, encode, ...out }) {
  const info = { ...job.info, encode, peak: Math.round(g.peak / 1e6) };
  g.peak = g.bytes;
  if (job.waiting) await Promise.race([until(job, () => !job.waiting), new Promise((r) => setTimeout(r, 1500))]);
  if (job.proof) {
    info.match = +alike(preview, job.proof).toFixed(3);
    if (info.match < 0.75) {
      if (out.picture) out.picture.close();
      throw new Error('the picture does not match the shutter frame (' + info.match + ')');
    }
  }
  postMessage({ t: 'done', id: job.id, ...out, info }, out.picture ? [out.picture] : []);
}

/** The JPEG file, with its capture date. */
async function jpeg(canvas, w, h, { quality, meta }) {
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  // iOS can hand out a 1x1 picture without an error, so the file has to be as large as it should be, in pixels and in bytes.
  const size = blob && (await jpegSize(blob));
  if (!blob || blob.type !== 'image/jpeg' || blob.size < 100 + (w * h) / 2000 || (size && (size.w !== w || size.h !== h))) throw new Error('Could not encode image');
  if (!meta) return blob;
  try {
    return await withExif(blob, meta);
  } catch {
    return blob; // a photo without its date is better than none
  }
}

/** The picture in thumbnail size. */
function small(canvas, w, h) {
  const k = Math.min(1, THUMB / Math.max(w, h));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = c.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

const tiny = (c) => c.convertToBlob({ type: 'image/jpeg', quality: 0.75 });

/** Do both show the same thing? Correlation of brightness on a coarse grid, 1 = the same. */
function alike(...pictures) {
  const n = 24;
  const [a, b] = pictures.map((picture) => {
    const ctx = new OffscreenCanvas(n, n).getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(picture, 0, 0, n, n);
    const px = ctx.getImageData(0, 0, n, n).data;
    const y = Array.from({ length: n * n }, (_, i) => 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
    const mean = y.reduce((p, q) => p + q, 0) / y.length;
    return y.map((v) => v - mean);
  });
  const dot = (p, q) => p.reduce((s, v, i) => s + v * q[i], 0);
  if (dot(b, b) / b.length < 4) return 1; // a blank wall proves nothing
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b) + 1e-9);
}

/**
 * Which conversion does the page apply to this camera's values, see seen() in finish.js? Compares the same small picture
 * with and without it. It is a matter of the phone, not of the scene: where a scene does not tell, what is known counts.
 * @returns {{gamma?: number, off?: number}} off: mean difference that is left
 */
export function fitCurve(raw, seen, known = 1) {
  const pairs = [];
  for (let i = 0; i < raw.length; i++) if (i % 4 !== 3 && raw[i] > 6 && raw[i] < 249 && seen[i] < 253) pairs.push([raw[i] / 255, seen[i] / 255]);
  if (pairs.length < 200) return {};
  const list = [known, 1, 1.96, 2.22].map((gamma) => ({ gamma, off: pairs.reduce((s, [a, b]) => s + Math.abs(asSeen(a, gamma) - b), 0) / pairs.length }));
  const low = Math.min(...list.map((c) => c.off));
  const { gamma, off } = list.find((c) => c.off <= low + 0.0015);
  return { gamma: low < 0.04 ? gamma : undefined, off: +off.toFixed(4) };
}

const SIZE = `
uniform sampler2D u_src;
out vec4 o;
void main() { ivec2 s = textureSize(u_src, 0); o = vec4(s.x / 256, s.x % 256, s.y / 256, s.y % 256) / 255.0; }`;

/** Merge and finish a small made-up scene and look at the result: proves this phone's graphics can do it all. */
async function selfTest() {
  const W = 288;
  const H = 320;
  const scene = (dx, dy, seed) => {
    const px = new Uint8ClampedArray(W * H * 4);
    let r = seed;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const u = x + dx;
        const v = y + dy;
        const i = (y * W + x) * 4;
        r = (r * 1103515245 + 12345) & 0x7fffffff;
        const noise = ((r >> 12) % 33) - 16;
        const tex = 24 * Math.sin(u / 5) * Math.cos(v / 7) + 20 * Math.sin((u + v) / 23);
        px[i] = (u > W / 2 ? 190 : 70) + tex + noise;
        px[i + 1] = 120 + tex + noise;
        px[i + 2] = (v > H / 2 ? 180 : 60) + tex + noise;
        px[i + 3] = 255;
      }
    }
    return new ImageData(px, W, H);
  };
  const b = new Burst(g, { w: W, h: H, rect: { x: 0, y: 0, w: W, h: H } });
  b.begin(b.split(scene(0, 0, 1)));
  await b.add(b.split(scene(3, -2, 2)));
  await b.add(b.split(scene(-4, 1, 3)));
  let px;
  await finish(g, b.result(), {
    look: LOOKS.photo,
    show: (canvas) => {
      const c = new OffscreenCanvas(W, H);
      const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0);
      px = ctx.getImageData(0, 0, W, H).data;
    },
  });
  b.release();
  g.reset();
  const mean = (x0, y0) => {
    const s = [0, 0, 0];
    for (let y = y0; y < y0 + 60; y++) for (let x = x0; x < x0 + 60; x++) for (let c = 0; c < 3; c++) s[c] += px[(y * W + x) * 4 + c] / 3600;
    return s;
  };
  const tl = mean(20, 20);
  const tr = mean(W - 80, 20);
  const bl = mean(20, H - 80);
  if (!(tr[0] - tl[0] > 60 && bl[2] - tl[2] > 60 && Math.abs(tr[2] - tl[2]) < 25 && Math.abs(bl[0] - tl[0]) < 25)) throw new Error('self test: ' + [tl, tr, bl].map((s) => s.map(Math.round).join(',')).join(' '));
}
