// Small shared helpers. No dependencies.

export const $ = (id) => document.getElementById(id);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Create an element. Text is always set with textContent (never innerHTML). */
export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (k === 'data') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else if (k in node && k !== 'list') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
  return (n / 1073741824).toFixed(1) + ' GB';
}

export function withTimeout(promise, ms, label = 'operation') {
  let t;
  const timeout = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(label + ' timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.92) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), type, quality);
    } catch (e) {
      reject(e);
    }
  });
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Release a canvas's backing store right away (matters on iOS, where canvas memory is capped). */
export function freeCanvas(c) {
  if (c) {
    c.width = 1;
    c.height = 1;
  }
}

/** Serial async queue: operations run strictly one after another. */
export class Queue {
  constructor() {
    this.tail = Promise.resolve();
  }
  run(fn) {
    const p = this.tail.then(fn, fn);
    this.tail = p.then(
      () => {},
      () => {}
    );
    return p;
  }
}

// In-memory diagnostic log (never leaves the device; shown in Settings > Diagnostics).
const LOG = [];
export function log(...parts) {
  const line =
    new Date().toISOString().slice(11, 19) +
    ' ' +
    parts
      .map((p) => {
        if (p instanceof Error) return p.name + ': ' + p.message;
        if (typeof p === 'object') {
          try {
            return JSON.stringify(p);
          } catch {
            return String(p);
          }
        }
        return String(p);
      })
      .join(' ');
  LOG.push(line);
  if (LOG.length > 150) LOG.shift();
  if (typeof console !== 'undefined') console.debug('[cam]', line);
}
export const getLog = () => LOG.slice();

export function errText(e) {
  if (!e) return 'Unknown error';
  if (typeof e === 'string') return e;
  return e.message || e.name || String(e);
}

/** Wait for the next decoded video frame (or a short timeout if the API is missing / stalled). */
export function nextFrame(video, timeoutMs = 400) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(finish);
    else requestAnimationFrame(() => requestAnimationFrame(finish));
    setTimeout(finish, timeoutMs);
  });
}

/** Let the browser handle input and paint before carrying on (a macrotask, not a microtask). */
export const pause = () => new Promise((r) => setTimeout(r, 0));

/** Wait for n animation frames (falls back to a timer when frames are not being produced). */
export function frames(n = 1) {
  return new Promise((resolve) => {
    let left = n;
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    const step = () => (--left <= 0 ? finish() : requestAnimationFrame(step));
    requestAnimationFrame(step);
    setTimeout(finish, 60 * n + 60);
  });
}

// Timings of the last operations (shown in Settings > Diagnostics, never sent anywhere).
const PERF = [];
export function perf(what, parts) {
  const line =
    what +
    ' ' +
    Object.entries(parts)
      .map(([k, v]) => k + '=' + (typeof v === 'number' ? Math.round(v) : v))
      .join(' ');
  PERF.push(new Date().toISOString().slice(11, 19) + ' ' + line);
  if (PERF.length > 24) PERF.shift();
  if (typeof console !== 'undefined') console.debug('[cam] perf', line);
}
export const getPerf = () => PERF.slice();

export const isStandalone = () =>
  (typeof navigator !== 'undefined' && navigator.standalone === true) ||
  (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);

/**
 * Calls `fn(now)` once per new camera frame. Uses requestVideoFrameCallback when the browser
 * delivers it, and falls back to a throttled requestAnimationFrame if those callbacks stop
 * arriving (some browsers skip them while the <video> is covered by another element).
 */
export class FrameLoop {
  constructor(video, fn, { maxFps = 0, fallbackFps = 30 } = {}) {
    this.video = video;
    this.fn = fn;
    this.maxFps = maxFps;
    this.fallbackFps = fallbackFps;
    this.on = false;
    this.seq = 0;
    this.useRaf = !(video && video.requestVideoFrameCallback);
  }

  start() {
    if (this.on) return this;
    this.on = true;
    this.last = 0;
    this.lastCb = performance.now();
    this._arm();
    this.watch = setInterval(() => {
      if (this.on && !this.useRaf && performance.now() - this.lastCb > 450) {
        this.useRaf = true;
        this._arm();
        this._probe();
      }
    }, 200);
    return this;
  }

  /** After a stall: back to real camera frames once three of them arrive in a row. */
  _probe(n = 0, at = performance.now()) {
    this.video.requestVideoFrameCallback(() => {
      if (!this.on || !this.useRaf) return;
      const now = performance.now();
      const count = now - at < 200 ? n + 1 : 1;
      if (count < 3) return this._probe(count, now);
      this.useRaf = false;
      this.lastCb = now;
      this._arm();
    });
  }

  _arm() {
    const id = ++this.seq;
    const cb = (now, about) => {
      if (id !== this.seq || !this.on) return;
      this.lastCb = performance.now();
      const fps = this.useRaf ? this.maxFps || this.fallbackFps : this.maxFps;
      if (!fps || now - this.last >= 1000 / fps - 4) {
        this.last = now;
        try {
          this.fn(now, about); // about: what the browser knows of the camera frame; not there on the timer path
        } catch (e) {
          log('frame loop', e);
        }
      }
      if (id === this.seq && this.on) this._arm();
    };
    if (this.useRaf) requestAnimationFrame(cb);
    else this.video.requestVideoFrameCallback(cb);
  }

  stop() {
    this.on = false;
    this.seq++;
    clearInterval(this.watch);
  }
}
