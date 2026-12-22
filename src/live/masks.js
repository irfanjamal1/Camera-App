// Where the outline of the subject comes from.
//
// A source is any object with  run(rgba, w, h) -> Promise<{mask, w, h}>:  a small picture in, one byte per
// point out (0 = background, 255 = subject). `rgba` is handed over: do not touch it afterwards. A source may
// name the size it likes best (w, h; 256 x 256 otherwise) and return the memory of the picture as `rgba`, and
// as `enough` the share of the picture that makes a subject (see settle.js).

import url from 'worker:./worker.js';
import { log, withTimeout } from '../util.js';

const LOAD_MS = 60000; // the first use downloads 2.4 MB
const RUN_MS = 8000;
const RESTARTS = 2;
const HEALTHY = 100; // so many outlines after a restart, and the failures before it are forgotten
const IDLE_MS = 60000; // then the memory of the model is given back

class Person {
  constructor() {
    this.w = this.h = 256;
    this.where = ''; // 'worker' | 'page'
    this.worker = null;
    this.model = null;
    this.loading = null;
    this.waiting = new Map();
    this.next = 1;
    this.failures = 0;
    this.found = 0; // outlines since the model was loaded
  }

  /** Get the model ready. Rejects when it cannot be loaded; may be tried again. */
  load() {
    if (!this.loading) {
      this.loading = this._load().catch((e) => {
        this.loading = null;
        throw e;
      });
    }
    return this.loading;
  }

  async _load() {
    const t0 = performance.now();
    if (typeof Worker === 'function' && this.failures <= RESTARTS) {
      try {
        const m = await this._start();
        this.w = m.w;
        this.h = m.h;
        this.where = 'worker';
        log('person model ready', { ms: Math.round(performance.now() - t0), simd: m.simd, size: m.w + 'x' + m.h, mb: m.mb });
        this._rest();
        return this;
      } catch (e) {
        log('person model: no worker', e);
        this._stop(e);
      }
    }
    // Slower for the page, but it works everywhere.
    const { PersonModel } = await import('./person.js');
    this.model = await withTimeout(PersonModel.load(document.baseURI), LOAD_MS, 'Loading the person model');
    this.w = this.model.iw;
    this.h = this.model.ih;
    this.where = 'page';
    log('person model ready on the page', { ms: Math.round(performance.now() - t0) });
    return this;
  }

  _start() {
    this.found = 0;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no answer')), LOAD_MS);
      const worker = (this.worker = new Worker(url));
      worker.onerror = (e) => {
        clearTimeout(timer);
        const error = new Error(e.message || 'the worker could not be loaded');
        reject(error);
        if (worker === this.worker) this._broke(error);
      };
      worker.onmessage = ({ data }) => {
        if (data.t === 'ready' || data.t === 'failed') {
          clearTimeout(timer);
          if (data.t === 'ready') resolve(data);
          else reject(new Error(data.why));
          return;
        }
        const job = this.waiting.get(data.id);
        if (!job) return;
        this.waiting.delete(data.id);
        clearTimeout(job.timer);
        if (data.t === 'mask') {
          if (++this.found === HEALTHY) this.failures = 0;
          job.resolve(data);
          return;
        }
        const error = new Error(data.why);
        job.reject(error);
        this._broke(error); // after a crash inside WebAssembly every further run fails as well
      };
      worker.postMessage({ t: 'load' });
    });
  }

  /** Nobody has asked for a minute: the model goes, and the next request loads it again. */
  _rest() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.where !== 'worker' || this.waiting.size) return;
      this.where = '';
      this.loading = null;
      this._stop();
    }, IDLE_MS);
  }

  _stop(error) {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    for (const job of this.waiting.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    this.waiting.clear();
  }

  /** The worker died or hangs: the next request starts a new one, and after a few of these the page does the work. */
  _broke(error) {
    if (this.where !== 'worker') return;
    log('person model stopped', error);
    this.failures++;
    this.where = '';
    this.loading = null;
    this._stop(error);
  }

  async run(rgba, w, h) {
    if (!this.where) await this.load();
    this._rest();
    if (this.where === 'page') {
      try {
        return { ...this.model.run(rgba, w, h), rgba };
      } catch (e) {
        this.where = '';
        this.loading = this.model = null;
        throw e;
      }
    }
    return new Promise((resolve, reject) => {
      const id = this.next++;
      const timer = setTimeout(() => this._broke(new Error('no outline within ' + RUN_MS / 1000 + ' s')), RUN_MS);
      this.waiting.set(id, { resolve, reject, timer });
      this.worker.postMessage({ t: 'run', id, rgba, w, h }, [rgba.buffer]);
    });
  }
}

/** The people in the picture. One model for the whole app, loaded on first use. */
export const person = new Person();

/**
 * Outline of the people in a picture of any size.
 * @param {Uint8Array | Uint8ClampedArray} rgba w x h pixels; the buffer is handed over
 * @returns {Promise<{mask: Uint8Array, w: number, h: number}>} one byte per point, usually 256 x 256 over the whole picture
 */
export const personMask = (rgba, w, h) => person.run(rgba, w, h);
