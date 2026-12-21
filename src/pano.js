// Sweep panorama. As the phone pans, the centre strip of each camera frame is pasted side by side.
// How far the camera moved between frames is measured from the pictures themselves (motion.js),
// so no motion-sensor permission is needed.

import { makeCanvas, freeCanvas, clamp, log, FrameLoop, even } from './util.js';
import { estimateShift, grayFromRGBA } from './motion.js';

const MAX_PIXELS = 15.5e6; // iOS canvas limit is 16.7M pixels
const FEATHER = 28; // blend width between strips (pano pixels)

export class Pano {
  /**
   * @param {HTMLVideoElement} video
   * @param {{onProgress?: Function, onWarn?: Function, onAutoStop?: Function}} hooks
   */
  constructor(video, hooks = {}) {
    this.video = video;
    this.hooks = hooks;
    this.loop = null;
    this.running = false;
  }

  start() {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh) throw new Error('Camera not ready');
    this.vw = vw;
    this.vh = vh;
    this.H = even(Math.min(vh, 1440));
    this.s = this.H / vh;
    this.fw = Math.round(vw * this.s);
    this.maxW = Math.max(this.fw * 2, Math.min(16000, Math.floor(MAX_PIXELS / this.H)));
    this.canvas = makeCanvas(this.maxW, this.H);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, this.maxW, this.H);

    const gs = 320 / Math.max(vw, vh);
    this.gw = Math.max(32, Math.round(vw * gs));
    this.gh = Math.max(32, Math.round(vh * gs));
    this.k = this.fw / this.gw; // pano pixels per analysis pixel
    this.gc = makeCanvas(this.gw, this.gh);
    this.gctx = this.gc.getContext('2d', { willReadFrequently: true, alpha: false });

    this.first = makeCanvas(this.fw, this.H);
    this.first.getContext('2d', { alpha: false }).drawImage(v, 0, 0, vw, vh, 0, 0, this.fw, this.H);

    this.ref = this._gray();
    this.refX = 0; // camera position (pano px) at the reference frame
    this.refY = 0;
    this.hint = { dx: 0, dy: 0 };
    this.camX = 0;
    this.camY = 0;
    this.dir = 0;
    this.ox = 0;
    this.painted = 0;
    this.minY = 0;
    this.maxY = 0;
    this.farthest = 0;
    this.bad = 0;
    this.frames = 0;
    this.running = true;
    this.loop = new FrameLoop(v, () => this._frame()).start();
    return this;
  }

  _gray() {
    this.gctx.drawImage(this.video, 0, 0, this.vw, this.vh, 0, 0, this.gw, this.gh);
    return grayFromRGBA(this.gctx.getImageData(0, 0, this.gw, this.gh).data, this.gw, this.gh, 1).data;
  }

  /** Paste pano-scale frame columns [c0, c1) at canvas x `X`, fading in over the leading `feather` px. */
  _paste(c0, c1, X, featherSide) {
    c0 = clamp(c0, 0, this.fw);
    c1 = clamp(c1, 0, this.fw);
    if (c1 - c0 < 1) return;
    const { ctx, video, s, H } = this;
    const y = this.camY;
    const draw = (a, b, alpha) => {
      if (b - a <= 0) return;
      ctx.globalAlpha = alpha;
      ctx.drawImage(video, a / s, 0, (b - a) / s, this.vh, X + (a - c0), y, b - a, H);
    };
    const f = Math.min(FEATHER, (c1 - c0) / 2);
    const N = 7;
    if (featherSide === 'left') {
      for (let i = 0; i < N; i++) draw(c0 + (f * i) / N, c0 + (f * (i + 1)) / N, (i + 0.5) / N);
      draw(c0 + f, c1, 1);
    } else if (featherSide === 'right') {
      draw(c0, c1 - f, 1);
      for (let i = 0; i < N; i++) draw(c1 - f + (f * i) / N, c1 - f + (f * (i + 1)) / N, 1 - (i + 0.5) / N);
    } else draw(c0, c1, 1);
    ctx.globalAlpha = 1;
    this.minY = Math.min(this.minY, y);
    this.maxY = Math.max(this.maxY, y);
  }

  _frame() {
    if (!this.running) return;
    const v = this.video;
    if (v.videoWidth !== this.vw || v.videoHeight !== this.vh) {
      // The phone was rotated: finish with what we have.
      this.hooks.onAutoStop && this.hooks.onAutoStop('rotated');
      return;
    }
    this.frames++;
    const cur = this._gray();
    const rx = Math.round(this.gw * 0.14);
    const ry = Math.round(this.gh * 0.07);
    const est = estimateShift(this.ref, cur, this.gw, this.gh, { rx, ry, coarse: 4, hint: this.hint });

    // Trust a match only if it clearly stands out from neighbouring shifts (fails on blank walls
    // and on motion blur from sweeping too fast).
    const reliable = est.contrast > 8 && est.score < est.mean * 0.7;
    if (!reliable) {
      this.bad++;
      if (this.bad === 12) this.hooks.onWarn && this.hooks.onWarn('Slow down: not enough detail to track');
      return;
    }
    this.bad = 0;
    this.hint = { dx: est.dx, dy: est.dy };
    // Content moved by (dx, dy) in the picture, so the camera moved the opposite way.
    this.camX = this.refX - est.dx * this.k;
    this.camY = this.refY - est.dy * this.k;
    if (Math.abs(est.dx) > this.gw * 0.1 || Math.abs(est.dy) > this.gh * 0.05) {
      this.ref = cur;
      this.refX = this.camX;
      this.refY = this.camY;
      this.hint = { dx: 0, dy: 0 };
    }

    const { fw } = this;
    if (!this.dir) {
      if (Math.abs(this.camX) < fw * 0.05) return;
      this.dir = this.camX > 0 ? 1 : -1;
      this.ox = this.dir > 0 ? 0 : this.maxW - fw;
      this.ctx.drawImage(this.first, this.ox, 0);
      freeCanvas(this.first);
      this.first = null;
      this.painted = this.ox + fw / 2;
    }

    const Xf = this.ox + this.camX; // left edge of the current frame on the pano canvas
    const Xc = Xf + fw / 2;
    if (this.dir > 0) {
      this.farthest = Math.max(this.farthest, this.camX);
      if (Xc > this.painted + 2) {
        const from = this.painted - FEATHER;
        if (from - Xf < -1) this.hooks.onWarn && this.hooks.onWarn('Too fast: slow down');
        this._paste(from - Xf, fw / 2, Math.max(from, Xf), 'left');
        this.painted = Xc;
      }
      if (Xf + fw >= this.maxW - 1) this.hooks.onAutoStop && this.hooks.onAutoStop('full');
      else if (this.camX < this.farthest - fw * 0.6) this.hooks.onAutoStop && this.hooks.onAutoStop('reversed');
    } else {
      this.farthest = Math.min(this.farthest, this.camX);
      if (Xc < this.painted - 2) {
        const to = this.painted + FEATHER;
        if (to - Xf > fw + 1) this.hooks.onWarn && this.hooks.onWarn('Too fast: slow down');
        this._paste(fw / 2, to - Xf, Xc, 'right');
        this.painted = Xc;
      }
      if (Xf <= 1) this.hooks.onAutoStop && this.hooks.onAutoStop('full');
      else if (this.camX > this.farthest + fw * 0.6) this.hooks.onAutoStop && this.hooks.onAutoStop('reversed');
    }

    if (this.hooks.onProgress && this.frames % 2 === 0) {
      const span = this.extent();
      this.hooks.onProgress({ dir: this.dir, frac: (span.x1 - span.x0) / this.maxW, drift: this.camY / this.H, ...span });
    }
  }

  /** Painted region of the pano canvas so far. */
  extent() {
    if (!this.dir) return { x0: 0, x1: this.fw };
    return this.dir > 0 ? { x0: 0, x1: this.painted } : { x0: this.painted, x1: this.maxW };
  }

  /**
   * Finish the sweep. Returns the stitched canvas, or null if the camera never really moved.
   */
  stop() {
    if (!this.running) return null;
    this.running = false;
    if (this.loop) this.loop.stop();
    freeCanvas(this.gc);
    if (!this.dir) {
      freeCanvas(this.canvas);
      if (this.first) freeCanvas(this.first);
      return null;
    }
    const { fw, H } = this;
    const Xf = this.ox + this.camX;
    let x0;
    let x1;
    try {
      if (this.dir > 0) {
        const from = this.painted - FEATHER;
        this._paste(from - Xf, fw, Math.max(from, Xf), 'left');
        x0 = 0;
        x1 = Math.min(this.maxW, Math.round(Xf + fw));
      } else {
        const to = this.painted + FEATHER;
        this._paste(0, to - Xf, Math.max(0, Xf), 'right');
        x0 = Math.max(0, Math.round(Xf));
        x1 = this.maxW;
      }
    } catch (e) {
      log('pano final strip', e);
      const span = this.extent();
      x0 = Math.round(span.x0);
      x1 = Math.round(span.x1);
    }
    // Keep only the band every strip covers (the hand never sweeps perfectly level).
    let top = Math.ceil(Math.max(0, this.maxY));
    let bottom = Math.floor(H + Math.min(0, this.minY));
    if (bottom - top < H * 0.4) {
      top = 0;
      bottom = H;
    }
    const w = even(x1 - x0) - 2 > 16 ? even(x1 - x0 - 2) : 16;
    const h = even(bottom - top - 2);
    const out = makeCanvas(w, h);
    out.getContext('2d', { alpha: false }).drawImage(this.canvas, x0 + 1, top + 1, w, h, 0, 0, w, h);
    freeCanvas(this.canvas);
    this.canvas = null;
    log('pano done', { w, h, frames: this.frames, dir: this.dir });
    return out;
  }

  abort() {
    this.running = false;
    if (this.loop) this.loop.stop();
    freeCanvas(this.canvas);
    freeCanvas(this.gc);
    if (this.first) freeCanvas(this.first);
  }
}
