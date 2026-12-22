// The same effect without WebGL2: canvases on top of each other, as the app did it for every phone before.
// The background is the whole picture blurred (the subject included), and the outline is not refined.

import { makeCanvas, freeCanvas } from '../util.js';
import { Settle } from './settle.js';

export class Flat {
  /** @param {HTMLCanvasElement} canvas one without a WebGL context */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    if (!this.ctx) throw new Error('no 2D canvas');
    this.settle = new Settle();
    this.lost = false;
    this.behind = false;
    this.parts = {};
    this.asked = false;
  }

  async ready() {}

  get active() {
    return this.settle.active;
  }

  /** One of the canvases this works with, in the size asked for. */
  _part(name, w, h, o = {}) {
    w = Math.max(2, Math.round(w));
    h = Math.max(2, Math.round(h));
    const c = (this.parts[name] ||= makeCanvas(w, h));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const x = c.getContext('2d', o);
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'medium';
    return x;
  }

  render(video, crop, { size, small, sigma, mirror }) {
    const { ctx, parts, canvas } = this;
    const { w: W, h: H } = size;
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    this.small = small;
    // Scale the (possibly 12 MP) camera frame down once; everything else works from this copy.
    this._part('base', W, H, { alpha: false }).drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, W, H);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    if (mirror) {
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
    }
    ctx.globalCompositeOperation = 'copy';
    if (!this.settle.active || !parts.mask) ctx.drawImage(parts.base, 0, 0); // nobody in view: the plain picture
    else {
      // Cheap, smooth blur: shrink in stages, then enlarge in stages.
      const k = Math.max(1, Math.max(W, H) / 320);
      this._part('s1', W / k, H / k, { alpha: false }).drawImage(parts.base, 0, 0, W / k, H / k);
      const div = Math.max(2, sigma * 2);
      this._part('s2', W / div, H / div, { alpha: false }).drawImage(parts.s1, 0, 0, W / div, H / div);
      const s2 = parts.s2;
      this._part('s3', s2.width * 4, s2.height * 4, { alpha: false }).drawImage(s2, 0, 0, s2.width * 4, s2.height * 4);
      ctx.drawImage(parts.mask, 0, 0, W, H);
      ctx.globalCompositeOperation = 'source-in';
      ctx.drawImage(parts.base, 0, 0);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.drawImage(parts.s3, 0, 0, W, H);
    }
    ctx.restore();
  }

  ask() {
    if (this.asked || !this.parts.base) return false;
    this.asked = true;
    return true;
  }

  /** Reading back waits for the graphics processor here; it is only this small picture. */
  take() {
    const { w, h } = this.small;
    const x = this._part('small', w, h, { willReadFrequently: true, alpha: false });
    x.drawImage(this.parts.base, 0, 0, w, h);
    return x.getImageData(0, 0, w, h).data;
  }

  answer(found) {
    if (!this.asked) return;
    this.asked = false;
    if (!found) return;
    const steady = this.settle.add(found.mask, found.w, found.enough);
    const x = this._part('mask', found.w, found.h);
    const id = x.createImageData(found.w, found.h);
    for (let i = 0, j = 3; i < steady.length; i++, j += 4) id.data[j] = (steady[i] - 76) * 2.5;
    x.putImageData(id, 0, 0);
  }

  redraw() {} // this canvas keeps its picture

  forget() {
    this.settle.reset();
  }

  release() {
    this.settle.reset();
    this.asked = false;
    for (const k in this.parts) freeCanvas(this.parts[k]);
    this.parts = {};
  }
}
