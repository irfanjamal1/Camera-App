// Portrait worker: finds what the photo is about, blurs the rest and writes the JPEG. The page's thread stays free.
//
// Page -> worker: {t: 'start', model} {t: 'photo', id, picture, tap, strength, quality, meta} {t: 'people', id, found}
//                 {t: 'outline', id, rgba, w, h, point}
// Worker -> page: {t: 'ready', ok, net, why} {t: 'people', id, rgba, w, h} (who is in this small picture?)
//                 {t: 'done', id, blob, thumb, w, h, kind, info} {t: 'done', id, mask, w, h, rgba} {t: 'failed', id, why, fatal}
//                 {t: 'alive'} (a photo has got a step further)

import { Gpu } from '../photo/gl.js';
import { withExif } from '../photo/exif.js';
import { readGraph, unpackModel } from './model.js';
import { Net } from './net.js';
import { Lens, compileLens } from './lens.js';
import { findSubject, dropIslands, resembles } from './mask.js';

const STILL = 512; // pixels a side the network sees of a photo: what it was trained with
const LIVE = 256; // of the live picture: four times faster, the outline a little coarser
const PEOPLE = 256; // what the person model wants
const THUMB = 360;

/** @type {Gpu | null} */
let g = null;
/** @type {Net | null} */
let net = null;
const plans = new Map(); // size -> the network ready to run at that size
const waiting = new Map(); // photo id -> takes the page's answer about people
let chain = Promise.resolve(); // one thing after another

const why = (e) => String((e && e.message) || e).slice(0, 300);
const alive = () => postMessage({ t: 'alive' });

function plan(size) {
  if (!plans.has(size)) plans.set(size, net.plan(size));
  return plans.get(size);
}

/** Run the network on what is in plan.photo. */
async function outline(size, points) {
  const p = plan(size);
  net.run(p, points);
  const px = await g.read(p.result);
  const mask = new Uint8Array(size * size);
  for (let i = 0; i < mask.length; i++) mask[i] = px[i * 4];
  return mask;
}

const handlers = {
  async start({ model }) {
    const t0 = performance.now();
    let trouble = '';
    try {
      g = new Gpu(new OffscreenCanvas(16, 16));
      compileLens(g);
      await g.ready();
      if (model) {
        // Without the network the person model alone still makes portraits of people.
        try {
          net = new Net(g.gl, readGraph(unpackModel(new Uint8Array(model))));
          await selfTest();
        } catch (e) {
          net = null;
          trouble = why(e);
        }
      }
      if (g.lost) throw new Error('graphics context lost');
      postMessage({ t: 'ready', ok: true, net: !!net, why: trouble, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      g = null;
      postMessage({ t: 'ready', ok: false, why: why(e) });
    }
  },

  photo: (o) => queue(o, photo),

  people({ id, found }) {
    const go = waiting.get(id);
    waiting.delete(id);
    if (go) go(found);
  },

  /** The outline of the thing at one point of a small live picture. */
  outline: (o) =>
    queue(o, async ({ id, rgba, w, h, point }) => {
      if (!net) throw new Error('no outline network');
      const t = g.texture(w, h, 'rgba8');
      g.data(t, rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba.buffer));
      const p = plan(LIVE);
      g.pass(compileLens(g).scale, p.photo, { u_t: t, u_size: [LIVE, LIVE] });
      g.free(t);
      const mask = dropIslands(await outline(LIVE, [point]), LIVE, [point]);
      postMessage({ t: 'done', id, mask, w: LIVE, h: LIVE, rgba }, [mask.buffer, rgba.buffer]); // the memory goes back for the next picture
    }),
};

onmessage = ({ data }) => handlers[data.t](data);

function queue(o, work) {
  chain = chain.then(async () => {
    try {
      if (!g || g.lost) throw new Error('graphics context lost');
      await work(o);
    } catch (e) {
      postMessage({ t: 'failed', id: o.id, why: why(e), fatal: !g || g.lost || !!e.fatal });
    }
  });
}

/** Ask the page who is in the picture (the person model runs there). No answer in time counts as nobody. */
function askPeople(id, rgba) {
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    setTimeout(() => resolve(null), 6000);
    postMessage({ t: 'people', id, rgba: rgba.buffer, w: PEOPLE, h: PEOPLE }, [rgba.buffer]);
  });
}

async function photo({ id, picture, tap, strength, quality, meta }) {
  const t0 = performance.now();
  let lens = null;
  let asked = 0; // time spent on the people (ms)
  alive();
  try {
    const before = glance(picture);
    lens = new Lens(g, picture);
    const people = async () => {
      const from = performance.now();
      const t = g.texture(PEOPLE, PEOPLE, 'rgba8');
      lens.scale(lens.small, t);
      const found = await askPeople(id, await g.read(t));
      g.free(t);
      asked = performance.now() - from;
      return found;
    };
    const ask = async (points) => {
      const mask = await outline(STILL, points);
      alive();
      return mask;
    };
    if (net) lens.scale(lens.small, plan(STILL).photo);
    const found = await findSubject({ ask: net && ask, size: STILL, tap, people });
    const seen = performance.now();
    if (found.mask) {
      lens.blur(found, strength);
      await g.done();
      alive();
    }
    lens.show();
    // The canvas holds the picture only until this task ends: read it out right here.
    const { w, h } = lens;
    const small = reduced(g.canvas, w, h);
    if (!resembles(glance(small), before)) throw new Error('the picture came out wrong');
    const [blob, thumb] = await Promise.all([jpeg(g.canvas, w, h, quality, meta), small.convertToBlob({ type: 'image/jpeg', quality: 0.75 }), g.settled()]);
    const end = performance.now();
    const info = { subject: found.kind, percent: Math.round((found.share || 0) * 100), runs: found.runs, people: Math.round(asked), outline: Math.round(seen - t0 - asked), blur: Math.round(end - seen), textures: Math.round((g.peak + (net ? net.bytes : 0)) / 1e6) };
    postMessage({ t: 'done', id, blob, thumb, w, h, kind: found.kind, info });
  } finally {
    waiting.delete(id);
    picture.close(); // the lens has done so already, if there is one
    if (lens) lens.release();
    g.peak = g.bytes;
  }
}

/** The JPEG file, with its capture date. */
async function jpeg(canvas, w, h, quality, meta) {
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  if (!blob || blob.type !== 'image/jpeg' || blob.size < 100 + (w * h) / 2000) throw new Error('Could not encode image'); // iOS can hand out a 1x1 picture without an error
  try {
    return await withExif(blob, meta);
  } catch {
    return blob; // a photo without its date is better than none
  }
}

/** The canvas in small, for the gallery. */
function reduced(canvas, w, h) {
  const k = Math.min(1, THUMB / Math.max(w, h));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = c.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

/**
 * Brightness of a picture on a 16 x 16 grid, without the graphics code above. The mean of 256 places per field:
 * browsers may take single points when they make a picture this small, and then grass or gravel is noise.
 */
function glance(picture) {
  const ctx = new OffscreenCanvas(256, 256).getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.drawImage(picture, 0, 0, 256, 256);
  const px = ctx.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256);
  for (let i = 0; i < 65536; i++) out[((i >> 12) << 4) | ((i >> 4) & 15)] += (0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2]) / 256;
  return out;
}

/** The network has to find a drawn disc: catches a graphics processor or driver that computes nonsense. */
async function selfTest() {
  const S = STILL;
  const inside = (i) => Math.hypot(((i % S) + 0.5) / S - 0.45, (Math.floor(i / S) + 0.5) / S - 0.55) < 0.22;
  const px = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) px.set(inside(i) ? [200, 60, 40, 255] : [150, 165, 170, 255], i * 4);
  const p = plan(S);
  g.data({ ...p.photo, format: 'rgba8' }, px);
  const m = await outline(S, [[0.45, 0.55]]);
  let both = 0;
  let any = 0;
  for (let i = 0; i < m.length; i++) {
    const a = m[i] > 127;
    const b = inside(i);
    if (a && b) both++;
    if (a || b) any++;
  }
  if (!(both / any > 0.8)) throw new Error('the outline network failed its test (' + (both / any).toFixed(2) + ')');
}
