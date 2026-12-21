// Time-lapse and slo-mo. Both write an MP4 directly (WebCodecs), giving every frame the timestamp
// it should have on playback instead of the time it was captured.

import { Mp4Encoder } from './mp4.js';
import { makeCanvas, freeCanvas, even, log, FrameLoop } from './util.js';

const OUT_FPS = 30;
const FRAME_US = 1e6 / OUT_FPS;

export function fitDims(vw, vh, maxLong) {
  const s = Math.min(1, maxLong / Math.max(vw, vh));
  return { w: even(vw * s), h: even(vh * s) };
}

/** Draw the current video frame so it covers the canvas (centre crop), optionally mirrored. */
export function drawCover(ctx, video, W, H, mirror) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  const ar = W / H;
  let sw = vw;
  let sh = vw / ar;
  if (sh > vh) {
    sh = vh;
    sw = vh * ar;
  }
  if (mirror) {
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
  if (mirror) ctx.restore();
  return true;
}

export class Lapse {
  /**
   * @param {{video: HTMLVideoElement, interval: number, mirror?: boolean,
   *          onTick?: (frames: number, outSeconds: number) => void, onLimit?: () => void}} o
   */
  constructor(o) {
    this.o = o;
    this.maxFrames = OUT_FPS * 120; // two minutes of output
    this.frames = 0;
    this.running = false;
  }

  async start() {
    const v = this.o.video;
    if (!v.videoWidth) throw new Error('Camera not ready');
    const { w, h } = fitDims(v.videoWidth, v.videoHeight, 1920);
    this.canvas = makeCanvas(w, h);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.enc = await Mp4Encoder.create({ width: w, height: h, fps: OUT_FPS, bitrate: Math.round(w * h * 5.5) });
    if (this.aborted) {
      this.abort();
      throw new Error('Cancelled');
    }
    this.running = true;
    this.t0 = performance.now();
    this._capture();
    this._arm();
    return this;
  }

  /** Give up without producing a file (start took too long, or failed half way). */
  abort() {
    this.aborted = true;
    this.running = false;
    clearTimeout(this.timer);
    if (this.enc) this.enc.close();
    if (this.canvas) freeCanvas(this.canvas);
  }

  _arm() {
    if (!this.running) return;
    // Drift-free schedule: frame n is due at t0 + n * interval.
    const due = this.t0 + this.frames * this.o.interval;
    this.timer = setTimeout(() => {
      if (!this.running) return;
      this._capture();
      this._arm();
    }, Math.max(0, due - performance.now()));
  }

  _capture() {
    try {
      if (!drawCover(this.ctx, this.o.video, this.canvas.width, this.canvas.height, this.o.mirror)) return;
      this.enc.add(this.canvas, this.frames * FRAME_US);
      this.frames++;
      this.o.onTick && this.o.onTick(this.frames, this.frames / OUT_FPS);
      if (this.frames >= this.maxFrames) {
        this.running = false;
        this.o.onLimit && this.o.onLimit();
      }
    } catch (e) {
      log('lapse capture', e);
      this.error = e;
      this.running = false;
      this.o.onLimit && this.o.onLimit();
    }
  }

  get seconds() {
    return (performance.now() - this.t0) / 1000;
  }

  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    try {
      const blob = await this.enc.finish();
      return { blob, duration: this.frames / OUT_FPS, frames: this.frames, w: this.canvas.width, h: this.canvas.height };
    } finally {
      freeCanvas(this.canvas);
    }
  }
}

export class SloMo {
  /**
   * @param {{video: HTMLVideoElement, factor: number, mirror?: boolean,
   *          onTick?: (realSeconds: number) => void, onLimit?: () => void}} o
   */
  constructor(o) {
    this.o = o;
    this.maxReal = 20; // seconds of real time
    this.running = false;
    this.k = 0; // next output frame index
    this.sources = 0;
    this.blended = 0;
  }

  async start() {
    const v = this.o.video;
    if (!v.videoWidth) throw new Error('Camera not ready');
    const { w, h } = fitDims(v.videoWidth, v.videoHeight, 1280);
    this.w = w;
    this.h = h;
    this.prev = makeCanvas(w, h);
    this.cur = makeCanvas(w, h);
    this.out = makeCanvas(w, h);
    this.pctx = this.prev.getContext('2d', { alpha: false });
    this.cctx = this.cur.getContext('2d', { alpha: false });
    this.octx = this.out.getContext('2d', { alpha: false });
    this.enc = await Mp4Encoder.create({ width: w, height: h, fps: OUT_FPS, bitrate: Math.round(w * h * 7) });
    if (this.aborted) {
      this.abort();
      throw new Error('Cancelled');
    }
    this.running = true;
    this.t0 = 0;
    this.prevT = -1;
    this.loop = new FrameLoop(v, (now) => this._frame(now), { fallbackFps: 60 }).start();
    return this;
  }

  /** Give up without producing a file (start took too long, or failed half way). */
  abort() {
    this.aborted = true;
    this.running = false;
    if (this.loop) this.loop.stop();
    if (this.enc) this.enc.close();
    freeCanvas(this.prev);
    freeCanvas(this.cur);
    freeCanvas(this.out);
  }

  _emit(canvas) {
    this.enc.add(canvas, this.k * FRAME_US);
    this.k++;
  }

  _frame(now) {
    if (!this.running) return;
    try {
      if (!this.t0) this.t0 = now;
      const t = now - this.t0; // real milliseconds since the recording began
      if (!drawCover(this.cctx, this.o.video, this.w, this.h, this.o.mirror)) return;
      this.sources++;
      const f = this.o.factor;
      if (this.prevT < 0) {
        this._emit(this.cur);
      } else {
        const span = (t - this.prevT) * f; // output milliseconds covered by this pair of frames
        const startOut = this.prevT * f;
        const endOut = t * f;
        // Under load, skip the in-between frames and keep only the newest one.
        const overloaded = this.enc.backlog > 12;
        while (this.k * (1000 / OUT_FPS) <= endOut) {
          const T = this.k * (1000 / OUT_FPS);
          const a = span > 0 ? (T - startOut) / span : 1;
          if (overloaded && endOut - T > 1000 / OUT_FPS) {
            this.k++;
            continue;
          }
          if (a >= 0.94) this._emit(this.cur);
          else if (a <= 0.06) this._emit(this.prev);
          else {
            // No real frame exists for this instant: synthesise one by cross-fading its neighbours.
            this.octx.globalAlpha = 1;
            this.octx.drawImage(this.prev, 0, 0);
            this.octx.globalAlpha = a;
            this.octx.drawImage(this.cur, 0, 0);
            this.octx.globalAlpha = 1;
            this._emit(this.out);
            this.blended++;
          }
        }
      }
      // cur becomes prev
      const c = this.prev;
      this.prev = this.cur;
      this.cur = c;
      const x = this.pctx;
      this.pctx = this.cctx;
      this.cctx = x;
      this.prevT = t;
      this.o.onTick && this.o.onTick(t / 1000);
      if (t / 1000 >= this.maxReal) {
        this.running = false;
        this.o.onLimit && this.o.onLimit();
      }
    } catch (e) {
      log('slomo frame', e);
      this.error = e;
      this.running = false;
      this.o.onLimit && this.o.onLimit();
    }
  }

  get seconds() {
    return this.prevT > 0 ? this.prevT / 1000 : 0;
  }

  async stop() {
    this.running = false;
    if (this.loop) this.loop.stop();
    const real = this.seconds;
    try {
      const blob = await this.enc.finish();
      return {
        blob,
        duration: this.k / OUT_FPS,
        frames: this.k,
        w: this.w,
        h: this.h,
        sourceFps: real > 0 ? this.sources / real : 0,
        blended: this.blended,
      };
    } finally {
      freeCanvas(this.prev);
      freeCanvas(this.cur);
      freeCanvas(this.out);
    }
  }
}
