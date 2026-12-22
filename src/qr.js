// A small look at the live picture about once a second: reads QR codes like the iPhone camera does and
// measures how dark the scene is. All the work is done in a worker (qr-worker.js), so the viewfinder and the
// shutter notice next to nothing. The decoded text is untrusted input: it is only ever shown as text, and
// only http(s) links can be opened.

import { makeCanvas, log, withTimeout } from './util.js';

const FIRST_MS = 1000; // after the camera is ready: starting up comes first
const EVERY_MS = 1000;
const SOON_MS = 250; // something looks like a code: look again while it is being framed
const SOON_MAX = 8; // ... for a moment only, in case it never turns into text
const LOST_MS = 2500; // a code stays on screen this long after it was last read
const REST_MS = 30000; // unused this long: give the worker's memory back
const START_LIMIT_MS = 20000; // the first visit loads the worker over the network
const LOOK_LIMIT_MS = 6000;
const SMALL = [80, 640]; // long side of the picture when the page has to shrink it itself: for the light only, for codes

/** Returns a safe http(s) URL object for the text, or null. */
export function safeLink(text) {
  if (typeof text !== 'string' || text.length > 2048) return null;
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!url.hostname || url.username || url.password) return null;
  return url;
}

/**
 * What to show for a code. A link gives its host and the rest apart, because the host is what tells whose site it
 * is and must never be cut away; URL writes foreign letters in it as xn--..., so look-alikes give themselves away.
 * @returns {{host: string, rest: string} | {text: string}}
 */
export function qrLabel(text) {
  const link = safeLink(text);
  if (link) return { host: link.host, rest: link.pathname.length > 1 ? link.pathname.slice(0, 120) : '' };
  // Without characters that are invisible or turn the reading direction around.
  return { text: String(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim().slice(0, 80) };
}

export class Lookout {
  /**
   * @param {HTMLVideoElement} video
   * @param {{url: string, onCode: (text: string | null) => void, onLight?: (luma: number) => void, idle?: () => boolean, codes?: () => boolean}} o
   *   onCode: the text of the code in view, null when it has left; onLight: mean brightness, 0 to 255
   *   idle: no look while this returns false; codes: look for QR codes at all?
   */
  constructor(video, { url, onCode, onLight = () => {}, idle = () => true, codes = () => true }) {
    Object.assign(this, { video, url, onCode, onLight, idle, codes });
    this.on = false;
    this.timer = 0;
    this.last = null;
    this.seen = 0;
    this.soon = 0;
    this.worker = null;
    this.asked = false; // a frame is with the worker
    this.fails = 0;
    this.direct = typeof VideoFrame === 'function'; // hand over camera frames as they are (iOS 16.4+)
    this.black = 0; // 1 = check a black frame against the other route, 2 = checked
    this.stats = { looks: 0, page: 0, worker: 0 };
  }

  start() {
    if (this.on || typeof Worker !== 'function') return;
    this.on = true;
    this._next(FIRST_MS);
  }

  stop() {
    this._show(null);
    if (!this.on) return;
    this.on = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.asked || this._close(), REST_MS);
  }

  _next(ms) {
    if (!this.on) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this._look(), ms);
  }

  _show(text) {
    if (text === this.last) return;
    this.last = text;
    this.onCode(text);
  }

  async _look() {
    const v = this.video;
    if (this.asked || !v.videoWidth || document.hidden || !this.idle()) return this._next(EVERY_MS);
    this.asked = true;
    let wait = EVERY_MS;
    try {
      if (!this.worker) await this._open();
      if (this.on && v.videoWidth && !document.hidden && this.idle()) wait = this._digest(await this._ask());
      this.fails = 0;
    } catch (e) {
      // Not loaded, crashed or stuck: start over with a new worker, less and less often.
      this._close();
      wait = Math.min(60000, 4000 * 2 ** this.fails++);
      if (this.fails < 5) log('qr worker', e);
    }
    this.asked = false;
    this._next(wait);
  }

  async _open() {
    this.worker = new Worker(this.url);
    const hello = await this._call({ hello: true }, [], START_LIMIT_MS);
    if (!hello.canvas) this.direct = false;
  }

  _close() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }

  /** One message to the worker and its answer; there is never a second one on its way. */
  _call(message, transfer, ms) {
    const w = this.worker;
    const answer = new Promise((resolve, reject) => {
      w.onmessage = (e) => resolve(e.data);
      w.onerror = (e) => reject(new Error(e.message || 'could not be loaded'));
      w.postMessage(message, transfer);
    });
    return withTimeout(answer, ms, 'QR worker');
  }

  async _ask() {
    const t0 = performance.now();
    const codes = this.codes();
    const direct = this.direct && this.black !== 1;
    let page = 0;
    let r;
    let frame = null;
    try {
      if (direct) frame = new VideoFrame(this.video); // only points at the camera's buffer; shrinking it is the worker's job
      const { message, transfer } = frame ? { message: { frame }, transfer: [frame] } : this._pixels(codes);
      const answer = this._call({ ...message, codes }, transfer, LOOK_LIMIT_MS);
      page = performance.now() - t0;
      r = await answer;
      if (r.error) throw new Error(r.error);
    } catch (e) {
      if (frame) {
        frame.close(); // still ours if it could not be sent; the camera has only a few of these buffers
        if (this.fails) this.direct = false; // twice in a row: from now on the page copies the picture
      }
      throw e;
    }
    // All black can be a dark pocket, or a browser that cannot draw camera frames in a worker. Compare once.
    if (this.black === 1) {
      this.black = 2;
      if (r.luma > 4) {
        this.direct = false;
        log('qr: handed-over frames are black, copying instead');
      }
    } else if (direct && r.luma < 1 && !this.black) this.black = 1;
    const s = this.stats;
    s.looks++;
    s.page += (page - s.page) / Math.min(s.looks, 20);
    s.worker += (r.ms - s.worker) / Math.min(s.looks, 20);
    return r;
  }

  _pixels(codes) {
    const v = this.video;
    const s = Math.min(1, SMALL[+codes] / Math.max(v.videoWidth, v.videoHeight));
    const w = Math.max(32, Math.round(v.videoWidth * s));
    const h = Math.max(32, Math.round(v.videoHeight * s));
    if (!this.canvas) this.canvas = makeCanvas(w, h);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    ctx.drawImage(v, 0, 0, w, h);
    const { buffer } = ctx.getImageData(0, 0, w, h).data;
    return { message: { buffer, w, h }, transfer: [buffer] };
  }

  /** Reports what was seen and says when to look again. */
  _digest(r) {
    if (!this.on) return EVERY_MS;
    const now = performance.now();
    if (r.text) {
      this.seen = now;
      this._show(r.text);
    } else if (this.last !== null && now - this.seen > LOST_MS) this._show(null);
    this.onLight(r.luma);
    if (!r.near) this.soon = 0;
    return r.near && !r.text && this.soon++ < SOON_MAX ? SOON_MS : EVERY_MS;
  }
}
