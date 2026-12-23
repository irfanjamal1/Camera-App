// The live picture with a soft background (Portrait preview, Cinematic recording): picks the way this phone can do
// it, keeps the outline coming while the picture runs on, and notices when something breaks.

import { $, log, perf, makeCanvas, freeCanvas, withTimeout, sleep } from '../util.js';
import { Compositor, look, compare } from './compose.js';
import { Flat } from './flat.js';
import { person } from './masks.js';

const EVERY = 2; // an outline for every second frame; the ones between follow the subject's movement
const TAKE_MS = 3000;
const STUCK_MS = 2000;
const RESTORE_MS = 3000; // a lost graphics context may come back by itself
const TROUBLE = 2; // after this many failures of the graphics path the simple one is used

let trouble = 0;
let opening = Promise.resolve();
/** Canvas -> its compositor (null: drawn on in 2D). A canvas can have one context only, and compiled shaders are worth keeping. @type {WeakMap<HTMLCanvasElement, Compositor | null>} */
const known = new WeakMap();

/** A canvas that had a context of the wrong kind, or a broken one, is replaced by a copy without any. */
function fresh(old) {
  const c = old.cloneNode(false);
  old.replaceWith(c);
  return c;
}

export class LiveView {
  /**
   * Get ready to draw into the canvas with this id. Take `canvas` from the result: it may be a new element.
   * @param {string} id
   * @param {{source?: {run: Function, load?: Function, w?: number, h?: number} | null}} o source: see masks.js; people by default
   * @returns {Promise<LiveView>}
   */
  static open(id, o = {}) {
    const next = opening.then(() => LiveView._open(id, o.source || person)); // never two at once on one canvas
    opening = next.catch(() => {});
    return next;
  }

  static async _open(id, source) {
    const loaded = source.load ? source.load() : null;
    if (loaded) loaded.catch(() => {}); // looked at below
    let engine = null;
    let way = 'gpu';
    if (trouble < TROUBLE) {
      try {
        let canvas = $(id);
        engine = known.get(canvas);
        if (engine && engine.lost) engine = null;
        if (!engine) {
          if (known.has(canvas)) canvas = fresh(canvas);
          known.set(canvas, (engine = new Compositor(canvas)));
        }
        await withTimeout(engine.ready(), 10000, 'Preparing the graphics');
      } catch (e) {
        trouble++;
        engine = null;
        log('live blur: no WebGL2', e);
      }
    }
    if (!engine) {
      way = '2d';
      engine = new Flat(fresh($(id)));
      known.set(engine.canvas, null); // the next try with WebGL2 needs another canvas
    }
    await loaded;
    return new LiveView(engine, way, source);
  }

  constructor(engine, way, source) {
    this.engine = engine;
    this.way = way;
    this.source = source;
    this.canvas = engine.canvas;
    this.frames = 0; // drawn
    this.missed = 0; // left out because the graphics processor was still busy
    this.masks = 0;
    this.cost = 0; // time one frame takes on the page's own thread (ms)
    this.delay = 0; // from a frame to its outline (ms)
    this.tone = 1;
    this.checked = way !== 'gpu';
    this.closed = false;
    this.born = performance.now();
    this.memory = null;
    this.busy = false;
    this.errors = 0;
    this.lostAt = 0;
    this.stuckAt = 0;
    this.broken = false;
    this.onBroken = null; // called once when this view cannot go on
  }

  /** There is a subject, so the background is being blurred. */
  get active() {
    return this.engine.active;
  }

  /** Use another source from now on (null: people). */
  use(source) {
    this.source = source || person;
    this.errors = 0;
    this.engine.forget();
  }

  /**
   * Draw the current camera frame. Call once per frame.
   * @param {HTMLVideoElement} video
   * @param {{sx: number, sy: number, sw: number, sh: number}} crop
   * @param {{w: number, h: number}} size of the canvas
   * @param {{mirror?: boolean, blur: number, patient?: boolean}} o blur: share of the long side; patient: give a lost
   *        graphics context time to come back (a recording cannot change to another canvas)
   * @returns {boolean} false when this frame was left out
   */
  draw(video, crop, size, { mirror = false, blur, patient = false }) {
    if (this.closed) return false;
    const { engine } = this;
    const began = performance.now();
    if (engine.lost) {
      this.lostAt ||= began;
      if (began - this.lostAt > (patient ? RESTORE_MS : 0)) this._broken('the graphics context was lost');
      return false;
    }
    this.lostAt = 0;
    if (engine.behind) {
      this.missed++;
      this.stuckAt ||= began;
      if (began - this.stuckAt > STUCK_MS) this._broken('the graphics processor does not answer');
      return false;
    }
    this.stuckAt = 0;
    const small = { w: this.source.w || 256, h: this.source.h || 256 };
    try {
      engine.render(video, crop, { size, small, mirror, tone: this.tone, sigma: Math.max(size.w, size.h) * blur, now: began });
    } catch (e) {
      if (!engine.lost) this._broken(e);
      return false;
    }
    if (this.frames % EVERY === 0 || !this.masks) this._outline(video, crop, small);
    this.frames++;
    const ms = performance.now() - began;
    this.cost = this.cost ? this.cost * 0.9 + ms * 0.1 : ms;
    return true;
  }

  /** Have the outline of the frame just drawn found. One at a time: the next request takes the newest frame. */
  async _outline(video, crop, small) {
    if (this.busy || !this.engine.ask()) return;
    this.busy = true;
    const { engine } = this;
    const asked = performance.now();
    let found = null;
    try {
      const seen = this.checked ? null : look(video, crop);
      let px = null;
      for (;;) {
        // Asked first: once this view is closed, the picture that arrives belongs to the view after it.
        if (this.closed || engine.lost || !engine.asked) return;
        if ((px = engine.take(this.memory))) break;
        if (performance.now() - asked > TAKE_MS) throw new Error('the graphics processor does not answer');
        await sleep(3);
      }
      this.memory = null;
      if (seen && !this._agrees(px, small, seen)) return;
      const { source } = this;
      const t0 = performance.now();
      const run = source.run(px, small.w, small.h);
      this.cost += (performance.now() - t0) * 0.1; // counts only where the model runs on the page
      const out = await withTimeout(run, 10000, 'Finding the outline');
      if (source !== this.source) return; // meant for the one before
      if (out.rgba) this.memory = new Uint8Array(out.rgba.buffer);
      found = out;
      this.masks++;
      this.errors = 0;
      this.delay = this.delay * 0.8 + (performance.now() - asked) * (this.masks > 1 ? 0.2 : 1);
    } catch (e) {
      if (this.closed) return;
      log('live blur outline', e);
      if (++this.errors < 3) return;
      if (this.source === person) this._broken('no outlines');
      else this.use(null);
    } finally {
      this.busy = false;
      if (!this.closed) engine.answer(found);
    }
  }

  /**
   * Compare the first frame as the graphics path has it with the same frame as the page draws it. They can differ in tone
   * (then the difference is evened out); a wrong or empty picture means that this phone needs the simple way.
   */
  _agrees(px, small, seen) {
    this.checked = true;
    const c = compare(px, small.w, small.h, seen);
    this.tone = c.tone;
    log('live blur', { way: this.way, canvas: this.canvas.width + 'x' + this.canvas.height, differs: +c.off.toFixed(3), tone: +c.tone.toFixed(3) });
    if (c.off < 0.16) return true;
    trouble = TROUBLE;
    this._broken('the picture came out wrong');
    return false;
  }

  _broken(why) {
    if (this.closed || this.broken) return;
    this.broken = true;
    if (this.way === 'gpu') trouble++;
    log('live blur stopped', why);
    if (this.onBroken) this.onBroken(why);
  }

  /** Nothing is drawn for a while: what is large is given back. Just go on with draw(). */
  rest() {
    if (!this.closed && this.engine.rest) this.engine.rest();
  }

  /** A copy of the picture on the canvas (its owner frees it), or null when there is none. */
  snapshot() {
    if (!this.frames || this.closed || this.engine.lost) return null;
    const c = makeCanvas(this.canvas.width, this.canvas.height);
    try {
      this.engine.redraw();
      c.getContext('2d', { alpha: false }).drawImage(this.canvas, 0, 0);
      return c;
    } catch (e) {
      log('live blur copy', e); // no memory for it: whoever asked goes on without
      freeCanvas(c);
      return null;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const s = (performance.now() - this.born) / 1000;
    if (this.way === 'gpu' && !this.broken && this.frames > 300) trouble = 0; // it does work here
    if (this.frames > 30) {
      const size = this.canvas.width + 'x' + this.canvas.height;
      perf('live', { way: this.way, size, fps: this.frames / s, page: this.cost.toFixed(1), outlines: this.masks / s, delay: this.delay, missed: this.missed });
    }
    this.engine.release();
    this.canvas.width = this.canvas.height = 2; // it holds two or three pictures of its size
  }
}
