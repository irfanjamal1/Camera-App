// Time-lapse and slo-mo. Both write an MP4 directly (WebCodecs), giving every frame the timestamp
// it should have on playback instead of the time it was captured.

import { Mp4Encoder } from './mp4.js';
import { fitDims, drawCover, areas } from './paint.js';
import { makeCanvas, freeCanvas, log, FrameLoop } from './util.js';

const OUT_FPS = 30;
const FRAME_US = 1e6 / OUT_FPS;

export { fitDims, drawCover };

/**
 * The camera measures the light anew all the time, and between the pictures of a time-lapse that shows as flicker. Each picture gets
 * the brightness that the ones before it lead to expect. Slow changes like dusk stay, and so do real ones like a lamp switched on.
 */
export class Steady {
  constructor() {
    this.before = null; // brightness of 64 areas of the last picture
    this.light = 1; // all changes so far
    this.even = 1; // the same, smoothed
  }

  /** Corrects the picture on this canvas. */
  apply(ctx) {
    const { canvas } = ctx;
    const now = areas((g) => g.drawImage(canvas, 0, 0, 64, 64));
    if (this.before) {
      // The middle value of all areas: something that moves through the picture does not count. Dark areas are mostly noise.
      const change = now.map((v, i) => (v + 4) / (this.before[i] + 4)).sort((a, b) => a - b)[32];
      this.light *= change;
      const real = change > 1.35 || change < 0.74;
      this.even = real ? this.light : this.even + (this.light - this.even) * 0.25;
    }
    this.before = now;
    const gain = Math.min(1.2, Math.max(0.8, this.even / this.light));
    if (Math.abs(gain - 1) < 0.008) return;
    ctx.save();
    if (gain < 1) {
      ctx.fillStyle = '#000';
      ctx.globalAlpha = 1 - gain;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = gain - 1;
      ctx.drawImage(canvas, 0, 0);
    }
    ctx.restore();
  }
}

export class Lapse {
  /**
   * @param {{video: HTMLVideoElement, interval: number, created?: number, mirror?: boolean,
   *          onTick?: (frames: number, outSeconds: number) => void, onLimit?: (e?: Error) => void}} o created: when it began (ms), goes into the file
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
    this.enc = await Mp4Encoder.create({ width: w, height: h, fps: OUT_FPS, bitrate: Math.round(w * h * 5.5), created: this.o.created });
    if (this.aborted) {
      this.abort();
      throw new Error('Cancelled');
    }
    this.running = true;
    this.steady = new Steady();
    this.late = 0; // hold-ups so far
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
    // Drift-free schedule: frame n is due at t0 + n * interval. After a hold-up of more than a whole interval it goes on from now:
    // catching up would put the same picture into the film several times.
    let due = this.t0 + this.late + this.frames * this.o.interval;
    const behind = performance.now() - due;
    if (behind > this.o.interval) {
      this.late += behind;
      due += behind;
    }
    this.timer = setTimeout(() => {
      if (!this.running) return;
      this._capture();
      this._arm();
    }, Math.max(0, due - performance.now()));
  }

  _capture() {
    try {
      if (!drawCover(this.ctx, this.o.video, this.canvas.width, this.canvas.height, this.o.mirror)) return;
      this.steady.apply(this.ctx);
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
      this.o.onLimit && this.o.onLimit(e);
    }
  }

  get seconds() {
    return (performance.now() - this.t0) / 1000;
  }

  /** @param {(() => void) | null} alive called while the encoder still gets on */
  async stop(alive = null) {
    this.running = false;
    clearTimeout(this.timer);
    try {
      const blob = await this.enc.finish(null, alive);
      return { blob, duration: this.enc.duration, frames: this.frames, w: this.canvas.width, h: this.canvas.height };
    } finally {
      freeCanvas(this.canvas);
    }
  }
}

export class SloMo {
  /**
   * @param {{video: HTMLVideoElement, factor: number, created?: number, mirror?: boolean,
   *          onTick?: (realSeconds: number) => void, onLimit?: (e?: Error) => void}} o created: when it began (ms), goes into the file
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
    this.enc = await Mp4Encoder.create({ width: w, height: h, fps: OUT_FPS, bitrate: Math.round(w * h * 7), created: this.o.created });
    if (this.aborted) {
      this.abort();
      throw new Error('Cancelled');
    }
    this.running = true;
    this.t0 = 0;
    this.prevT = -1;
    this.loop = new FrameLoop(v, (now, about) => this._frame(now, about), { fallbackFps: 60 }).start();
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

  _frame(now, about) {
    if (!this.running) return;
    try {
      // A busy page gets the picture late, and motion would stutter at half speed. Safari tells when the picture came from the camera.
      if (about && Math.abs(now - about.captureTime) < 500) now = about.captureTime;
      if (!this.t0) this.t0 = now;
      const t = Math.max(now - this.t0, this.prevT + 1); // real milliseconds since the recording began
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
      this.o.onLimit && this.o.onLimit(e);
    }
  }

  get seconds() {
    return this.prevT > 0 ? this.prevT / 1000 : 0;
  }

  /** @param {(() => void) | null} alive called while the encoder still gets on */
  async stop(alive = null) {
    this.running = false;
    if (this.loop) this.loop.stop();
    const real = this.seconds;
    try {
      const blob = await this.enc.finish(null, alive);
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
