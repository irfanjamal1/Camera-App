// Stand-ins for codecs and graphics, so that the real job of Enhance (enhance.js, codec.js, path.js, mp4io.js) runs in plain Node.
// Every picture is just its number. What goes wrong, and when, stands in `fault`; what happened, in `seen`.
// At the end the same for its row in the viewer (enhanceui.js): stand-ins for the page, the gallery, the store and the job.
import { registerHooks } from 'node:module';
import { readMp4, ptsOf, writeMp4, videoEntry } from '../src/mp4io.js';
import { unpackTiles } from '../src/video/filter.js';

export { unpackTiles };
const W = 640, H = 360, AVCC = Uint8Array.from([1, 100, 0, 31, 255, 225, 0, 1, 103, 1, 0, 1, 104]);
export const fault = {};
export const seen = {};
let camera = () => 0; // where the camera was at picture n, in pixels to the right
let painted = 0; // the picture on the canvas

registerHooks({
  resolve(name, from, next) {
    const by = from.parentURL || '';
    const mine = (/enhance\.js$/.test(by) && /(photo\/gl|video\/filter)\.js$/.test(name)) || (/enhanceui\.js/.test(by) && /(dom|frame|gallery|store|enhance)\.js$/.test(name));
    return next(mine ? import.meta.url : name, from);
  },
});

export class Gpu {
  constructor(canvas) {
    seen.contexts++;
    seen.open++;
    this.canvas = canvas;
    this.lost = false;
    this.gl = { getExtension: (n) => (n === 'WEBGL_lose_context' ? { loseContext: () => { if (!this.lost) seen.open--; this.lost = true; } } : null) };
  }
  async ready() {}
  async read(t) { return t; }
  free() {}
}

export class Filter {
  constructor(g, w, h) { Object.assign(this, { w, h, tile: 16, gridW: Math.ceil(w / 16), gridH: Math.ceil(h / 16), before: null }); }
  push({ n }) {
    const px = new Uint8Array(this.gridW * this.gridH * 4).fill(255), was = this.before;
    this.before = n;
    for (let i = 0; was !== null && i < px.length / 4; i++) {
      const v = Math.floor((camera(n) - camera(was)) * 16 + 2048 + ((i * 0.618) % 1)); // in sixteenths, as the shader packs it
      px.set([v & 255, 0, ((v >> 8) << 4) | 8, 255], i * 4);
    }
    return { y: { n }, c: {}, flow: was === null ? null : px, stats: was === null ? null : px };
  }
  learn() { this.sigma = 1; }
  show({ y }, view) { painted = y.n; seen.views[y.n] = view; }
}

const soon = (f) => (fault.pace ? setTimeout(f, fault.pace) : setImmediate(f));
class Codec {
  static async isConfigSupported(config) { return { supported: true, config }; }
  constructor({ output, error }) { Object.assign(this, { output, error, state: 'unconfigured', list: [], run: false }); this.constructor.open++; }
  configure() { this.state = 'configured'; }
  add(x) {
    if (this.state !== 'configured') throw new DOMException('closed', 'InvalidStateError');
    this.list.push(x);
    if (!this.run) ((this.run = true), soon(() => this.step()));
  }
  step() {
    this.run = false;
    if (this.state === 'closed') return;
    const x = this.list.shift();
    if (fault.before) fault.before(this, x.n);
    if (document.hidden || this.bad(x)) return this.close(), this.error(new DOMException('taken away', 'EncodingError'));
    this.give(x);
    if (this.list.length) ((this.run = true), soon(() => this.step()));
    else if (this.end) this.end();
  }
  flush() { return new Promise((r) => (this.list.length ? (this.end = r) : r())); }
  close() { if (this.state !== 'closed') this.constructor.open--; this.state = 'closed'; }
}
globalThis.VideoDecoder = class extends Codec {
  static open = 0;
  get decodeQueueSize() { return this.list.length; }
  decode(c) { this.add({ n: new DataView(c.data.buffer, c.data.byteOffset).getUint32(0), ...c }); }
  bad({ n, type }) { const first = !this.fed; this.fed = true; return (first && type !== 'key') || fault.damaged.has(n); }
  give({ n, timestamp }) { if (!fault.swallowed.has(n)) this.output({ n, timestamp, close() {} }); }
};
globalThis.VideoEncoder = class extends Codec {
  static open = 0;
  get encodeQueueSize() { return this.list.length; }
  encode(f, { keyFrame }) { this.add({ n: f.n, timestamp: f.timestamp, type: keyFrame ? 'key' : 'delta' }); }
  bad() { return fault.encoderDies.has(++seen.encoded); }
  give({ n, timestamp, type }) {
    this.output({ timestamp, type, byteLength: 4, copyTo: (u) => new DataView(u.buffer).setUint32(0, n) }, this.told ? undefined : { decoderConfig: { codec: 'avc1.64001f', description: AVCC } });
    this.told = true;
  }
};
globalThis.VideoFrame = class { constructor(canvas, { timestamp }) { this.n = painted; this.timestamp = timestamp; } close() {} };
globalThis.EncodedVideoChunk = class { constructor(o) { Object.assign(this, o); } };
const brush = new Proxy({}, { get: (t, k) => t[k] || (() => {}), set: () => true });
globalThis.document = {
  hidden: false,
  createElement: (tag) => (tag === 'canvas' ? { width: 0, height: 0, getContext: () => brush } : { videoWidth: W, set src(_) { soon(() => this.onloadedmetadata && this.onloadedmetadata()); }, removeAttribute() {}, load() {} }),
};

/** A recording of n pictures of this size, a key frame every `every`. move(t): where the camera is after t seconds. */
export function film(n, { fps = 30, every = 30, move = () => 0, size: [width, height] = [W, H] } = {}) {
  camera = (i) => move(i / fps);
  Object.assign(fault, { damaged: new Set(), swallowed: new Set(), encoderDies: new Set(), pace: 0, before: null });
  Object.assign(seen, { contexts: 0, open: 0, encoded: 0, views: [] });
  const number = (i) => { const u = new Uint8Array(4); new DataView(u.buffer).setUint32(0, i); return u; };
  const list = Array.from({ length: n }, (_, i) => i);
  return writeMp4([{ type: 'video', timescale: 90000, width, height, entry: videoEntry({ codec: 'avc1.64001f', width, height, description: AVCC, colr: null }), size: list.map(() => 4), key: list.map((i) => (i % every ? 0 : 1)), dur: list.map(() => 90000 / fps), part: (i, j) => list.slice(i, j).map(number) }]);
}

/** Runs the job. @returns pictures: the numbers in the new file; late: the largest error of their times in seconds; error: why it failed */
export async function job(blob, opt = {}) {
  const { enhance } = await import('../src/enhance.js');
  const { video } = await readMp4(blob);
  try {
    const r = await enhance(blob, { config: { codec: 'avc1.64001f', bitrate: 1e6 }, ...opt });
    const v = (await readMp4(r.blob)).video, u = new DataView(await r.blob.arrayBuffer());
    const pictures = v.off.map((o) => u.getUint32(o));
    return { stats: r.stats, first: r.first, pictures, late: Math.max(...pictures.map((n, i) => (i ? Math.abs(ptsOf(v, i) - ptsOf(video, n)) : 0))) };
  } catch (e) {
    return { error: e.message, pictures: [] };
  }
}

// ---------------------------------------------------------------------------------------------
// For enhanceui.js

/** unread: so many reads fail; asked: how often replace() was; told: toasts; written: what settled() waits for; thumb: what makeThumb() gives, drawing: it was asked; work(opt): what enhance() does; view: hook of the viewer. */
export const ui = { video: null, unread: 0, asked: 0, told: [], written: null, thumb: 'thumb', drawing: false, work: null, view: null };
class Element {
  constructor(tag) { Object.assign(this, { tag, nodeType: 1, hidden: false, className: '', textContent: '', children: [], attr: {}, on: {}, classList: { toggle() {} } }); }
  get firstChild() { return this.children[0]; }
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attr[k] = String(v); }
  addEventListener(type, f) { this.on[type] = f; }
  get says() { return this.children.length ? this.children.map((c) => c.says).join('|') : this.textContent; }
  tap(name) { for (const c of this.children) (c.textContent === name && c.on.click ? c.on.click() : c.tap(name)); }
}
/** A page with the row in its viewer. Each one is a new start of the app; what is noted stays. */
export async function page(no, idle) {
  const on = {};
  const listen = (type, f) => (on[type] = f);
  Object.assign(document, { hidden: false, addEventListener: listen, getElementById: () => ({ before: (row) => (ui.row = row) }) });
  if (!document.makes) ((document.makes = document.createElement), (document.createElement = (tag) => (/canvas|video/.test(tag) ? document.makes(tag) : new Element(tag))));
  globalThis.addEventListener = listen;
  globalThis.WebGL2RenderingContext = class {};
  const { initEnhance } = await import('../src/enhanceui.js?' + no);
  initEnhance({ idle });
  const { view } = ui;
  return { row: ui.row, view: () => (ui.view = view)(ui.video), hide(hidden) { document.hidden = hidden; on.visibilitychange?.(); }, leave: () => on.pagehide?.() };
}
export const enhance = (blob, opt) => ui.work(opt);
export const toast = (text) => ui.told.push(text);
export const ask = async () => true;
export const makeThumb = async () => ((ui.drawing = true), ui.thumb);
export const whenViewed = (f) => (ui.view = f);
export const showAgain = () => ui.view(ui.video);
export const status = () => ({ mode: 'disk', pendingWrites: ui.unread ? 1 : 0 });
export const get = async () => (ui.unread ? (ui.unread--, null) : ui.video);
export const settled = async () => ui.written;
export async function replace(uid, changes) {
  ui.asked++;
  if (ui.unread && ui.unread--) throw Object.assign(new Error('not now'), { code: 'unread' });
  if (ui.video) ui.view((ui.video = { ...ui.video, ...changes }));
  return ui.video;
}
