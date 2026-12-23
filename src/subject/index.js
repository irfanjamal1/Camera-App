// Portrait photos of anything: page side of the portrait worker (worker.js).
//
// Nothing depends on it: without WebGL in a worker (iOS 16 and older) and after any failure the app uses the
// older effect in seg.js, which knows people only and runs on the page.

import url from 'worker:./worker.js';
import { fetchBytes } from '../live/person.js';
import { personMask } from '../live/masks.js';
import { withTimeout } from '../util.js';
import { stillCounts } from '../request.js';

const MODEL = 'vendor/models/subject.bin';
const MARK = 'cam.subject.v1';
const MODEL_MS = 10000; // on a slow line the download goes on, see load()
const START_MS = 12000;
// Seconds without a sign of life from the worker while it has work: it hangs. The work itself may take longer on a slow phone.
const PHOTO_S = 15;
const OUTLINE_S = 4;
const FORGET = 5; // good portraits after which old trouble no longer counts
const LOAD_LATER_MS = 1500; // the camera comes first

export class Portraits {
  /** @param {{log: (...a: any[]) => void, build?: string, onChange?: () => void, onLost?: () => void}} o onChange: see `able`; onLost: the system took the graphics context away */
  constructor({ log, build = '', onChange = () => {}, onLost = () => {} }) {
    this.log = log;
    this.build = build;
    this.onChange = onChange;
    this.onLost = onLost;
    this.people = personMask; // who is in a small picture; the live preview uses the same model
    this.worker = null;
    this.loading = null;
    this.net = null; // is the outline network there? null: not known yet
    this.jobs = new Map();
    this.next = 1;
    this.wanted = false;
    this.photos = 0; // being made or waiting for the worker
    this.last = null; // the newest of them
    this.failures = 0;
    this.never = false; // no graphics in workers (iOS 16): it never works on this phone
    this.patience = PHOTO_S;
    this.left = false; // the app was in the background since this worker last did something: its context may be gone
    let mark = null;
    try {
      mark = JSON.parse(localStorage.getItem(MARK) || 'null');
    } catch {
      /* a fresh start */
    }
    if (!stillCounts(mark, build)) mark = null;
    const n = (v) => Math.min(9, Math.max(0, Number(v) || 0));
    const crashed = !!mark && mark.busy === true;
    this.strikes = mark ? n(mark.strikes) + (crashed ? 1 : 0) : 0;
    this.wins = mark && !crashed ? n(mark.wins) : 0; // good portraits since the last strike
    this.at = crashed ? Date.now() : (mark && Number(mark.at)) || 0; // time of that strike
    // It has made a portrait on this phone and never took the page down. Until then the photo is stored before the blur.
    this.proven = !Portraits.supported || (!!mark && mark.proven === true && !this.strikes);
    this._mark(false);
    // Being closed or left is not a crash.
    addEventListener('pagehide', () => this._mark(false));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.left = true;
        this._mark(false);
      }
      this._settle();
    });
  }

  static get supported() {
    return typeof Worker === 'function' && typeof OffscreenCanvas === 'function' && typeof OffscreenCanvas.prototype.convertToBlob === 'function' && typeof createImageBitmap === 'function';
  }

  /** Can any thing be kept sharp, not only people? True until it turns out that it cannot. */
  get able() {
    return Portraits.supported && !this.never && this.strikes < 2 && this.failures < 2 && this.net !== false;
  }

  /** Still set when the app starts: the page was killed (most likely for its memory) while it made a portrait. */
  _mark(busy) {
    try {
      localStorage.setItem(MARK, JSON.stringify({ strikes: this.strikes, proven: this.proven, busy, build: this.build, wins: this.wins, on: navigator.userAgent, at: this.at }));
    } catch {
      /* private browsing: no memory of crashes */
    }
  }

  /** Portrait mode is on the screen, or has been left. */
  use(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    this.failures = 0; // a new chance
    if (!this.worker) this.net = null;
    this._settle();
  }

  /**
   * Get ready while Portrait is on the screen; else give the memory back as soon as the last photo is done. In the
   * background too: iOS takes graphics contexts away there, and a small app is less likely to be ended.
   */
  _settle() {
    clearTimeout(this.timer);
    if (this.wanted && !document.hidden) this.timer = setTimeout(() => this.load(), LOAD_LATER_MS);
    else if (!this.photos) this._stop('Portrait has been left');
  }

  /** End the worker. What it was asked for is answered with an error. */
  _stop(why) {
    const { worker } = this;
    this.worker = null;
    this.loading = null;
    if (worker) worker.terminate();
    for (const job of [...this.jobs.values()]) job.reject(new Error(why));
  }

  /** @returns {Promise<boolean>} false: not on this phone, or not now */
  load() {
    if (this.loading) return this.loading;
    if (!Portraits.supported || this.never || this.strikes >= 2 || this.failures >= 2) return Promise.resolve(false);
    const t0 = performance.now();
    let worker = null;
    const started = (async () => {
      // Without the network (not stored yet and no connection) portraits of people still work.
      const download = fetchBytes(document.baseURI, MODEL);
      const model = await withTimeout(download, MODEL_MS, 'the outline network').catch((e) => (this.log('portrait network', e), null));
      if (this.loading !== started) return false; // the mode has been left meanwhile
      if (!model) {
        // Should it arrive later: start anew with it.
        const late = () => {
          if (this.loading !== started || this.photos) return;
          this._stop('starting again');
          this.net = null;
          this._settle();
        };
        download.then(late, () => {});
      }
      worker = this.worker = new Worker(url);
      const ready = await new Promise((resolve, reject) => {
        worker.onerror = (e) => reject(new Error('worker: ' + (e.message || 'could not be loaded')));
        worker.onmessage = ({ data }) => (data.t === 'ready' ? resolve(data) : this._message(data));
        setTimeout(() => reject(new Error('the worker did not start')), START_MS);
        worker.postMessage({ t: 'start', model }, model ? [model] : []);
      });
      if (!ready.ok) throw new Error(ready.why);
      if (worker !== this.worker) return false;
      worker.onerror = (e) => this._fail('worker: ' + e.message);
      this.net = ready.net;
      this.left = document.hidden;
      this.log('portrait engine ready', { ms: Math.round(performance.now() - t0), network: ready.net, why: ready.why || undefined });
      this.onChange();
      return true;
    })().catch((e) => {
      if (this.loading !== started) return false; // stopped on purpose
      this.never = e.message === 'no WebGL2' && !document.hidden;
      this._fail(e);
      return false;
    });
    this.loading = started;
    return started;
  }

  _message(m) {
    for (const job of this.jobs.values()) job.silent = 0; // also for what waits behind the one that gets on
    if (m.t === 'people') {
      this.people(new Uint8Array(m.rgba), m.w, m.h).then(
        ({ mask, w, h }) => this.worker && this.worker.postMessage({ t: 'people', id: m.id, found: { mask, w, h } }),
        (e) => {
          this.log('person model', e);
          if (this.worker) this.worker.postMessage({ t: 'people', id: m.id, found: null });
        }
      );
      return;
    }
    const job = this.jobs.get(m.id);
    if (m.t === 'done') this.left = document.hidden;
    if (job && m.t === 'done') job.resolve(m);
    else if (job) job.reject(new Error(m.why));
    if (!m.fatal) return;
    // The system took the graphics context away. While a photo was made: the next ones are stored plain first and made by
    // this worker alone, and after the second time the older effect does it.
    const lost = /context lost/.test(m.why);
    if (lost && this.photos && !document.hidden && !this.left) {
      this.strikes++;
      this.wins = 0;
      this.at = Date.now();
      this.proven = false;
      this.log('portrait: graphics lost while a photo was made', { strikes: this.strikes });
    }
    this._fail(m.why);
    if (lost) this.onLost();
  }

  /** The worker is stuck or broken: end it. The next request starts a new one, but not over and over. */
  _fail(why) {
    this.log('portrait engine off', why);
    this.failures++;
    this._stop(String((why && why.message) || why));
    this.onChange();
  }

  /** @param {number} patience seconds without a sign of life, see PHOTO_S */
  _ask(message, transfer, patience) {
    const { worker } = this;
    if (!worker) return Promise.reject(new Error('the portrait engine has been stopped'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      // Counted in looks, not in time: a sleeping page is not a hanging worker.
      const timer = setInterval(() => {
        if (!document.hidden && ++job.silent >= patience) this._fail('no sign of life for ' + patience + ' s');
      }, 1000);
      const end = (f) => (v) => {
        if (!this.jobs.delete(id)) return;
        clearInterval(timer);
        f(v);
      };
      const job = { silent: 0, resolve: end(resolve), reject: end(reject) };
      this.jobs.set(id, job);
      try {
        worker.postMessage({ ...message, id }, transfer);
      } catch (e) {
        job.reject(e);
      }
    });
  }

  /**
   * Make a portrait: the finished file, or null when it cannot be done here.
   * @param {ImageBitmap | HTMLCanvasElement} source a bitmap is used up, a canvas is left as it is
   * @param {{strength: number, tap: number[] | null, quality: number, meta: object}} o tap: [x, y] in 0..1 of the picture
   * @returns {Promise<{blob: Blob, thumb: Blob, w: number, h: number, kind: string, info: object} | null>} kind 'none': nothing was blurred
   */
  photo(source, o) {
    const work = this._photo(source, o);
    this.last = work.then(() => {}); // not the photo itself, or it would stay in memory
    return work;
  }

  async _photo(source, { strength, tap, quality, meta }) {
    this.photos++;
    try {
      if (!(await this.load())) return null;
      const picture = source instanceof ImageBitmap ? source : await withTimeout(createImageBitmap(source), 10000, 'Copying the photo');
      if (!this.worker) {
        if (picture !== source) picture.close();
        return null;
      }
      this._mark(true);
      const made = await this._ask({ t: 'photo', picture, tap, strength, quality, meta }, [picture], this.patience);
      this.failures = 0;
      if (this.strikes && ++this.wins >= FORGET) this.strikes = this.wins = this.at = 0;
      this.proven = !this.strikes;
      return made;
    } catch (e) {
      this.log('portrait', e);
      return null;
    } finally {
      this._mark(false);
      this.photos--;
      if (!this.wanted || document.hidden) this._settle();
    }
  }

  /**
   * A source of masks for the live preview (see live/masks.js): the outline of the thing at one point.
   * @param {() => number[] | null} point where it is in the picture now, 0..1
   */
  maskSource(point) {
    return {
      w: 256,
      h: 256,
      run: async (rgba, w, h) => {
        // Not in passing: it would bring the worker back after the mode has been left.
        if (!this.wanted || document.hidden || !(await this.load())) throw new Error('no outlines now');
        // A photo goes first, and its time must not count as the outline's.
        for (let made; made !== this.last; ) await (made = this.last);
        const at = point();
        if (!at) throw new Error('nothing chosen');
        const { mask, w: mw, h: mh, rgba: used } = await this._ask({ t: 'outline', rgba, w, h, point: at }, [rgba.buffer], OUTLINE_S);
        return { mask, w: mw, h: mh, rgba: used, enough: 0.001 };
      },
    };
  }
}
