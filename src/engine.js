// Page side of the darkroom worker (src/photo/worker.js): takes frames from the live picture without
// copying them, hands them over and returns the finished photo. The page's own thread stays free.
//
// Nothing depends on it: without a worker, WebGL2 or VideoFrame (iOS 16 and older), after a failed self
// test or after any error the app develops the plain shutter frame, as it always did.

import { stillCounts } from './request.js';

const MARK = 'cam.engine.v1';
const START_MS = 20000; // on some phones the first graphics context takes 15 s (WebKit bug 303827)
const SILENCE = 15; // seconds without a sign of life while there is work: the worker hangs
const TRIES = 3; // failures in a row, then it stays off until the app starts again
const PROOF = 3; // photos that have to come out well before the engine is trusted with the only copy
const FORGET = 9; // good photos after which an old crash no longer counts
const FLYING = 4; // frames on their way to the worker: the camera has few buffers, and stops without them

let missing = ''; // what the worker turned out not to have (WebGL2, until iOS 16): on such a phone it never works

/** What the last session left behind: `busy` still set means the page was killed while it merged. */
function readMark() {
  try {
    const m = JSON.parse(localStorage.getItem(MARK) || '{}');
    const n = (v) => Math.min(9, Math.max(0, Number(v) || 0));
    return { strikes: n(m.strikes), wins: n(m.wins), busy: m.busy === true, build: String(m.build || ''), on: String(m.on || ''), at: Number(m.at) || 0 };
  } catch {
    return { strikes: 0, wins: 0, busy: false, build: '' };
  }
}

export class Engine {
  /** @param {{log: (...a: any[]) => void, url?: string, build?: string, onLost?: () => void}} o onLost: the system took the graphics context away */
  constructor({ log, url = 'assets/photo-worker.js', build = '', onLost = () => {} }) {
    this.log = log;
    this.onLost = onLost;
    this.url = url;
    this.build = build;
    this.worker = null;
    this.ready = false;
    this.why = 'not started';
    this.wanted = false; // start() has been called: from then on the engine comes back by itself
    this.starting = null;
    this.jobs = new Map(); // oldest first
    this.next = 1;
    this.flying = 0;
    this.failures = 0; // in a row
    this.restarts = 0; // in this session
    this.patience = SILENCE;
    this.video = null;
    this.gamma = 1; // how the page shows this camera's values, see seen() in photo/finish.js
    this.upright = ''; // size of the camera frames that are known to arrive upright
    this.asked = false; // colour() waits for its answer
    const m = readMark();
    if (!stillCounts(m, build)) m.strikes = m.wins = m.at = 0; // a new version gets a new chance
    if (m.busy && m.build === build) {
      m.strikes++;
      m.wins = 0;
      m.at = Date.now();
    }
    this.at = m.at; // time of the last strike
    this.strikes = m.strikes;
    this.wins = m.wins;
    this._mark(false);
  }

  _mark(busy) {
    if (this._busy === busy) return;
    this._busy = busy;
    try {
      localStorage.setItem(MARK, JSON.stringify({ strikes: this.strikes, wins: this.wins, busy, build: this.build, on: navigator.userAgent, at: this.at }));
    } catch {
      /* private mode: no memory of crashes */
    }
  }

  /** It has worked on this phone and has not taken the page down since. */
  get trusted() {
    return this.strikes === 0 && this.wins >= PROOF;
  }

  /**
   * The page is going away or into the background. Being closed now is not a crash. Merges are given up: in the
   * background iOS drops graphics work without an error, and what comes out later would be wrong.
   */
  rest() {
    if (this.started) this.disturbed = true;
    this.left = true;
    for (const job of [...this.jobs.values()]) {
      if (!job.merging) continue; // a file that is being written, or a burst shot: better finished than lost
      this._send(job, { t: 'drop' });
      job.fail(new Error('the app was left'));
    }
    this.upright = ''; // the graphics context may be gone when we come back
    if (this.ready) this.worker.postMessage({ t: 'rest' });
    this._mark(false);
  }

  /** Something else needs the memory now: what the engine keeps ready for the next photo is given back at once. */
  clear() {
    if (this.ready && !this.jobs.size) this.worker.postMessage({ t: 'rest' });
  }

  /**
   * The graphics context was lost while a photo was made. On iOS the camera and every canvas go down with it. Counted like
   * a crash of the page: the next photos are stored plain first and ask for less, and after the second time the engine stays off.
   */
  _struck() {
    this.strikes++;
    this.wins = 0;
    this.at = Date.now();
    this._busy = null; // to be written down
    this.log('engine: graphics lost while a photo was made', { strikes: this.strikes });
  }

  static get supported() {
    return !missing && typeof Worker === 'function' && typeof OffscreenCanvas === 'function' && typeof VideoFrame === 'function' && typeof HTMLVideoElement.prototype.requestVideoFrameCallback === 'function';
  }

  /** Forget past failures (the user switched the feature on again). */
  forgive() {
    this.strikes = this.failures = this.at = 0;
    this._busy = null;
    this._mark(false);
  }

  /** Start the worker and let it prove itself. Call when the app is idle. @returns {Promise<boolean>} */
  start() {
    this.wanted = true;
    if (!this.starting) {
      if (!Engine.supported) this.why = missing || 'not supported by this browser';
      else if (this.strikes >= 2) this.why = 'switched off after ' + this.strikes + ' crashes';
      else if (this.failures < TRIES) this.starting = new Promise((resolve) => this._launch(resolve));
    }
    return this.starting || Promise.resolve(false);
  }

  _launch(resolve) {
    if (this.t0) this.restarts++;
    this.t0 = performance.now();
    this.disturbed = document.hidden;
    const timer = setTimeout(() => this._fail('the worker did not start'), START_MS);
    this.started = (ok) => {
      clearTimeout(timer);
      this.started = null;
      resolve(ok);
    };
    try {
      const worker = (this.worker = new Worker(this.url));
      worker.onerror = (e) => worker === this.worker && this._fail('worker: ' + (e.message || 'could not be loaded'));
      worker.onmessage = ({ data }) => worker === this.worker && this._message(data);
      worker.postMessage({ t: 'start' });
    } catch (e) {
      this._fail(String(e));
    }
  }

  /**
   * The worker is of no use any more: everyone who waits for it is told, and a new one starts clean. At once when
   * there was work to do, otherwise with the next camera or photo.
   * @param {boolean} [final] trying again would not help
   */
  _fail(why, final = false) {
    const working = this.jobs.size > 0;
    const starting = this.started;
    this.log('engine off', why);
    this.ready = false;
    this.why = why;
    this.starting = null;
    this.upright = '';
    this.asked = false;
    this.flying = 0;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    // Nobody is to blame for a context that iOS takes away from an idle engine, or for a test in the background.
    if ((working && !document.hidden) || (starting && !this.disturbed)) this.failures = final ? TRIES : this.failures + 1;
    for (const job of [...this.jobs.values()]) job.fail(new Error(why));
    this._mark(false);
    if (starting) starting(false);
    if (working && !document.hidden) this._again();
  }

  _again() {
    if (this.wanted && !this.starting) this.start();
  }

  _message(m) {
    if (this.head && this.head.id === m.id) this.silent = 0;
    if (m.t === 'ready') {
      if (m.why === 'no WebGL2' && !this.disturbed) missing = m.why;
      if (!m.ok) return this._fail(m.why, !m.lost && !this.disturbed);
      this.ready = true;
      this.why = '';
      this.log('engine ready', { start: Math.round(performance.now() - this.t0), test: m.ms, texture: m.max });
      this.started(true);
      if (this.video) this.colour(this.video);
      return;
    }
    if (m.t === 'lost') {
      // Contexts that iOS took away while the app was in the background are reported when it is back.
      const lost = /context lost/.test(m.why);
      if (lost && !document.hidden && !this.left && [...this.jobs.values()].some((job) => job.merging)) this._struck();
      this._fail(m.why);
      if (lost) this.onLost();
      return;
    }
    if (m.t === 'colour') {
      this.upright = m.size || '';
      this.asked = this.left = false;
      if (m.gamma) this.gamma = m.gamma;
      this.log('engine colour', { gamma: this.gamma, size: m.size, off: m.off, why: m.why });
      return;
    }
    if (m.t === 'took') this.flying--;
    const job = this.jobs.get(m.id);
    if (!job) {
      if (m.picture) m.picture.close();
    } else if (m.t === 'took') job.took(m.n);
    else if (m.t === 'want') job.want(m.n);
    else if (m.t === 'done') job.done(m);
    else if (m.t === 'failed') job.fail(new Error(m.why));
  }

  /** Post a message for a job; when that is impossible the job has failed. What was to be handed over is released. */
  _send(job, message, transfer = []) {
    try {
      this.worker.postMessage({ ...message, id: job.id }, transfer);
      return true;
    } catch (e) {
      for (const x of transfer) x.close();
      job.fail(e);
      return false;
    }
  }

  _job(extra = {}) {
    const job = { id: this.next++, ...extra };
    job.result = new Promise((resolve, reject) => {
      const end = (tell, well) => (x) => {
        if (!this.jobs.delete(job.id)) return;
        if (job.stop) job.stop();
        if (well && job.merging) this._won();
        if (this.jobs.size === 0) this._mark(false);
        tell(x);
      };
      job.done = end(resolve, true);
      job.fail = end(reject, false);
    });
    job.result.catch(() => {}); // whoever waits for it hears about it; nobody else has to
    this.jobs.set(job.id, job);
    if (!this.watch) this.watch = setInterval(() => this._look(), 1000);
    return job;
  }

  /** A photo has come out well. */
  _won() {
    this.failures = 0;
    if (this.wins >= FORGET) return;
    this.wins++;
    if (this.wins === FORGET) this.strikes = this.at = 0;
    this._busy = null; // to be written down with the next mark
  }

  /** Every second: does the oldest job get anywhere? Counted in looks, not in time: a sleeping page is not a hanging worker. */
  _look() {
    const head = this.jobs.values().next().value;
    if (!head) {
      clearInterval(this.watch);
      this.watch = this.head = null;
    } else if (head !== this.head) {
      this.head = head;
      this.silent = 0;
    } else if (!document.hidden && ++this.silent >= this.patience) {
      this._fail('no sign of life for ' + this.patience + ' s');
    }
  }

  /**
   * Take a photo from the live picture. The frame on screen now is taken before this returns; a few more
   * follow in the next moments, as many as the light calls for.
   * @param {HTMLVideoElement} video
   * @param {object} o
   * @param {{x: number, y: number, w: number, h: number}} [o.rect] the part to keep, in camera pixels
   * @param {'photo' | 'night' | 'plain'} [o.look] plain: this one frame as it is, only cropped, mirrored and with its colour filter
   * @param {number} [o.most] at most this many frames
   * @param {number} [o.least] at least this many, however bright it is
   * @param {number} [o.span] stop collecting after this many ms
   * @param {'file' | 'picture'} [o.out] a JPEG with thumbnail, or an ImageBitmap for further work
   * @param {(n: number) => void} [o.progress] frames in hand so far
   * @returns {{taken: Promise<number>, stop: () => void, drop: () => void, result: Promise<object>, proof: (canvas: HTMLCanvasElement) => void} | null}
   *          null: not possible right now, take the frame on the page
   */
  shoot(video, { rect, look = 'photo', most = 8, least = 1, span = 900, matrix = null, mirror = false, quality = 0.92, meta = null, out = 'file', progress }) {
    if (!this.ready) {
      this._again();
      return null;
    }
    const w = video.videoWidth;
    const h = video.videoHeight;
    const merging = look !== 'plain';
    if (document.hidden || !w || this.flying >= FLYING) return null;
    // Nobody checks a plain picture against another one: it is only taken when frames of this size are known to arrive upright.
    if (!merging && this.upright !== w + 'x' + h) {
      this.colour(video); // the phone has been turned, say: then the next shot can be taken
      return null;
    }
    let first;
    try {
      first = new VideoFrame(video, { timestamp: 0 });
    } catch (e) {
      this.log('engine frame', e);
      return null;
    }
    const stream = video.srcObject;
    let sent = 0;
    let acked = 0;
    let want = merging ? most : 1;
    let open = true;
    let finishTaking;
    let handle = 0;
    let timer = 0;
    const taken = new Promise((resolve) => (finishTaking = resolve));
    const stop = () => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      if (handle) video.cancelVideoFrameCallback(handle);
      if (this.worker) this._send(job, { t: 'close' });
      finishTaking(sent);
    };
    const job = this._job({
      stop,
      merging,
      took: (n) => {
        acked = n;
        if (progress) progress(n);
      },
      want: (n) => {
        want = Math.min(most, n);
        if (sent >= want) stop();
      },
    });
    const send = (frame) => {
      if (!this._send(job, { t: 'frame', frame }, [frame])) return;
      sent++;
      this.flying++;
    };
    const next = () => {
      if (!open) return;
      if (sent >= want) return stop();
      handle = video.requestVideoFrameCallback(() => {
        // Another camera, or the phone has been turned: these frames belong to another picture.
        if (video.srcObject !== stream || video.videoWidth !== w || video.videoHeight !== h) return stop();
        // The worker sets the pace: camera buffers are few, and none may wait in line.
        if (open && sent - acked < 2) {
          try {
            send(new VideoFrame(video, { timestamp: sent }));
          } catch (e) {
            this.log('engine frame', e);
            return stop();
          }
        }
        next();
      });
    };
    if (merging) this._mark(true);
    this._send(job, { t: 'open', w, h, rect: rect || { x: 0, y: 0, w, h }, look, most: want, least, gamma: this.gamma, matrix, mirror, quality, meta, out });
    send(first);
    if (!open) return null;
    timer = setTimeout(stop, span);
    next();
    return {
      taken,
      stop,
      result: job.result,
      /** Forget the photo and everything taken for it. */
      drop: () => {
        if (this.jobs.has(job.id)) this._send(job, { t: 'drop' });
        job.result.then((m) => m.picture && m.picture.close(), () => {}); // it may have been finished already
        job.fail(new Error('dropped'));
      },
      /** The same moment as the page drew it: the finished picture is compared with this one. */
      proof: (canvas) => {
        this._send(job, { t: 'proof', coming: true });
        createImageBitmap(canvas, { resizeWidth: 48, resizeHeight: 48, resizeQuality: 'medium' }).then(
          (picture) => (this.jobs.has(job.id) ? this._send(job, { t: 'proof', picture }, [picture]) : picture.close()),
          (e) => {
            this.log('engine proof', e);
            this._send(job, { t: 'proof' });
          }
        );
      },
    };
  }

  /** Encode a canvas (JPEG with capture date, thumbnail) without holding up the page. */
  async encode(canvas, { quality, meta }) {
    if (!this.ready) throw new Error('engine: ' + this.why);
    const picture = await createImageBitmap(canvas);
    const job = this._job();
    this._send(job, { t: 'encode', picture, quality, meta }, [picture]);
    return job.result;
  }

  /**
   * A camera has opened: let the worker learn whether its frames arrive upright and how their colours look on the
   * page. Cheap. Also brings the engine back when it was lost in the background.
   */
  colour(video) {
    this.video = video;
    if (!this.ready) return this._again();
    if (!video.videoWidth || this.asked) return;
    let frame;
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 32;
      const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
      frame = new VideoFrame(video, { timestamp: 0 });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(video, 0, 0, 32, 32);
      const px = ctx.getImageData(0, 0, 32, 32).data;
      this.worker.postMessage({ t: 'colour', frame, w: video.videoWidth, h: video.videoHeight, known: this.gamma, seen: { w: 32, h: 32, px } }, [frame]);
      this.asked = true;
    } catch (e) {
      if (frame) frame.close();
      this.log('engine colour', e);
    }
  }
}
