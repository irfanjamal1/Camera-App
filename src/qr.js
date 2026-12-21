// QR code detection in the viewfinder (like the iPhone camera). Decoding happens locally with jsQR.
// The decoded text is untrusted input: it is only ever shown as text, and only http(s) links can be opened.

import { makeCanvas, log } from './util.js';

// Reading a frame back from a 12 MP stream is not free, so look a little less often than "live".
const SCAN_EVERY_MS = 600;

let lib = null;
const loadLib = () => lib || (lib = import('jsqr').then((m) => m.default || m));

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

export class QrScanner {
  /**
   * @param {HTMLVideoElement} video
   * @param {(text: string | null) => void} onResult called with the decoded text, or null when it leaves view
   * @param {{idle?: () => boolean}} [opts] idle: scanning is skipped while this returns false
   */
  constructor(video, onResult, opts = {}) {
    this.video = video;
    this.onResult = onResult;
    this.idle = opts.idle || (() => true);
    this.timer = 0;
    this.active = false;
    this.last = null;
    this.lastSeen = 0;
    this.canvas = makeCanvas(2, 2);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  }

  start() {
    if (this.active) return;
    this.active = true;
    const tick = async () => {
      if (!this.active) return;
      try {
        await this._scan();
      } catch (e) {
        log('qr', e);
      }
      if (this.active) this.timer = setTimeout(tick, SCAN_EVERY_MS);
    };
    this.timer = setTimeout(tick, 600);
  }

  stop() {
    this.active = false;
    clearTimeout(this.timer);
    if (this.last !== null) {
      this.last = null;
      this.onResult(null);
    }
  }

  async _scan() {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh || document.hidden) return;
    if (!this.idle()) return; // never compete with a capture for the main thread
    const jsQR = await loadLib();
    if (!this.active) return;
    const s = Math.min(1, 480 / Math.max(vw, vh));
    const w = Math.max(64, Math.round(vw * s));
    const h = Math.max(64, Math.round(vh * s));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.drawImage(v, 0, 0, vw, vh, 0, 0, w, h);
    const img = this.ctx.getImageData(0, 0, w, h);
    const res = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
    const now = performance.now();
    const text = res && typeof res.data === 'string' && res.data.length ? res.data.slice(0, 2048) : null;
    if (text) {
      this.lastSeen = now;
      if (text !== this.last) {
        this.last = text;
        this.onResult(text);
      }
    } else if (this.last !== null && now - this.lastSeen > 2500) {
      this.last = null;
      this.onResult(null);
    }
  }
}
