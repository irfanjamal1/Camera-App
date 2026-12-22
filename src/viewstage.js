// The picture in the viewer: pinch, pan, double tap, swipe to the neighbours, pull down to close.
//
// Everything a finger does changes numbers here; the screen is written once per frame at most, and only
// transforms, so the browser moves finished layers and never lays the page out again during a gesture.
// What comes to rest has its final style at once, and an animation brings it there from where the finger
// left it. A touch on the way stops it where it is, and the gesture goes on from there.

import { el, clamp, log } from './util.js';
import { release } from './dom.js';

const GAP = 24; // px between two pictures (app.css says the same)
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const GLIDE = 'cubic-bezier(0.25, 0.6, 0.3, 1)'; // starts at the speed the finger had
const TAP_MS = 320; // between the two taps of a double tap

// Past a limit the picture follows the finger less and less, and never further than `size`.
const soft = (d, size) => Math.sign(d) * size * (1 - 1 / ((Math.abs(d) * 0.55) / size + 1));
const hard = (d, size) => (Math.sign(d) * size * (1 / (1 - Math.min(0.95, Math.abs(d) / size)) - 1)) / 0.55; // the way back
const bend = (v, [lo, hi], size) => (v < lo ? lo + soft(v - lo, size) : v > hi ? hi + soft(v - hi, size) : v);
const unbend = (v, [lo, hi], size) => (v < lo ? lo + hard(v - lo, size) : v > hi ? hi + hard(v - hi, size) : v);

const at = (x, y, s) => 'translate(' + x.toFixed(2) + 'px, ' + y.toFixed(2) + 'px) scale(' + s.toFixed(4) + ')';
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const isVideo = (node) => !!node && node.tagName === 'VIDEO';

/** Changes when a capture gets a new version. (The store hands out new objects on every read.) */
export const versionOf = (rec) => [rec.size, rec.w, rec.h, rec.thumb ? rec.thumb.size : 0].join(' ');

export class Stage {
  /**
   * @param {HTMLElement} root
   * @param {{step: (d: number) => void, close: () => void, name: (rec: object) => string}} hooks
   *        step: a swipe went to a neighbour (1 = the next one), to be answered with show()
   */
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.track = el('div', { class: 'track' });
    root.append(this.track);
    this.slides = new Map(); // uid -> slide: the capture on show and its two neighbours, never more
    this.on = null; // the slide on show
    this.pointers = new Map();
    this.runs = new Map(); // node -> the animation that brings it to its place
    this._home();
    const listen = (type, fn) => root.addEventListener(type, (e) => fn.call(this, e), { passive: false });
    listen('pointerdown', this._down);
    listen('pointermove', this._move);
    listen('pointerup', this._up);
    listen('pointercancel', this._cancel);
    listen('wheel', this._wheel);
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) listen(type, this._gesture);
    // A mouse that drags a picture would start the browser's own drag and drop. For a finger that belongs to the system menu.
    listen('dragstart', (e) => this.mouse && e.preventDefault());
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this._resized()).observe(root);
  }

  get zoomed() {
    return this.s > 1.01;
  }

  // -------------------------------------------------------------------------------------------
  // What is shown

  /** Show items[i] and get its neighbours ready. Called again for the capture on show, it takes over what changed. */
  show(items, i) {
    const rec = items[i];
    if (this.on && this.on.uid !== rec.uid) {
      if (isVideo(this.on.media)) this.on.media.pause();
      this._stop();
    }
    const near = new Map([[rec.uid, 0]]);
    if (items[i + 1]) near.set(items[i + 1].uid, 1);
    if (items[i - 1]) near.set(items[i - 1].uid, -1);
    for (const s of [...this.slides.values()]) if (!near.has(s.uid)) this._drop(s);
    for (const [uid, place] of near) {
      const r = items[i + place];
      const s = this.slides.get(uid) || this._make(r);
      s.place = place;
      s.box.style.setProperty('--at', place);
      s.box.classList.toggle('on', !place);
      s.box.setAttribute('aria-hidden', String(!!place));
      if (s.version !== versionOf(r)) this._renew(s, r);
      s.rec = r;
    }
    this.on = this.slides.get(rec.uid);
    if (!this.on.media) this._load(this.on);
    this._neighbours();
  }

  clear() {
    this._stop();
    this.pointers.clear();
    clearTimeout(this.leaving);
    this.leaving = 0;
    if (this.fade) this.fade.cancel();
    this.fade = null;
    for (const s of [...this.slides.values()]) this._drop(s);
    this.on = null;
  }

  _make(rec) {
    const pic = el('div', { class: 'pic' });
    const s = { uid: rec.uid, rec, version: versionOf(rec), box: el('div', { class: 'slide' }, pic), pic, media: null, urls: [], place: 0 };
    this._poster(s);
    this.track.append(s.box);
    this.slides.set(s.uid, s);
    return s;
  }

  _url(s, blob) {
    const u = URL.createObjectURL(blob);
    s.urls.push(u);
    return u;
  }

  /** The thumbnail fills the place until the real thing can be drawn. */
  _poster(s) {
    s.pic.style.backgroundImage = s.rec.thumb ? 'url("' + this._url(s, s.rec.thumb) + '")' : '';
  }

  _load(s) {
    if (s.rec.type === 'video') s.media = this._video(s);
    else {
      const img = (s.media = this._image(s));
      drawable(img).then((yes) => {
        if (s.media !== img) return;
        if (yes) return this._ready(s);
        log('viewer: a picture cannot be drawn', s.uid);
        img.hidden = !!s.rec.thumb; // no broken picture: its thumbnail stays
      });
    }
    s.pic.append(s.media);
  }

  _image(s) {
    return el('img', { alt: this.hooks.name(s.rec), decoding: 'async', src: this._url(s, s.rec.blob) });
  }

  /** The real thing can be drawn: the thumbnail behind it goes, and the neighbours may load. */
  _ready(s) {
    s.pic.style.backgroundImage = '';
    s.ready = true;
    this._neighbours();
  }

  _video(s, before = null) {
    const { rec } = s;
    // Where to go on. Read now: the old film is let go of before the new one is ready. (It may not have been ready itself: two switches in a row.)
    const from = (s.from = !before ? 0 : before.readyState ? before.currentTime : s.from);
    const v = el('video', { controls: true, playsInline: true, loop: true, 'aria-label': this.hooks.name(rec) });
    v.setAttribute('playsinline', '');
    // Its size is known only after the first bytes: without this the controls start in a small box and jump.
    if (rec.w && rec.h) {
      v.style.aspectRatio = rec.w + ' / ' + rec.h;
      v.style.width = Math.min(this.root.clientWidth, (this.root.clientHeight * rec.w) / rec.h) + 'px';
    }
    v.addEventListener(
      'loadedmetadata',
      () => {
        v.style.width = v.style.aspectRatio = '';
        if (from) v.currentTime = from;
      },
      { once: true }
    );
    v.addEventListener('loadeddata', () => s.media === v && (s.pic.style.backgroundImage = ''), { once: true });
    v.src = this._url(s, rec.blob);
    if (!before || !before.paused) v.play().catch(() => {});
    s.ready = true;
    return v;
  }

  /**
   * The same capture in a new version (a better one, say): it takes the place of the old one when it can be drawn.
   * One that cannot be drawn does not: then the old one stays.
   */
  _renew(s, rec) {
    const old = s.media;
    const version = versionOf(rec);
    s.rec = rec;
    s.version = version;
    if (!old || s.place) {
      this._unload(s);
      this._poster(s);
      return;
    }
    const swap = (media, done) => {
      s.media = media;
      old.replaceWith(media);
      halt(old);
      this._forget(s, done);
    };
    if (rec.type === 'video') {
      const before = s.urls;
      s.urls = [...before];
      this._poster(s);
      swap(this._video(s, isVideo(old) ? old : null), (u) => before.includes(u));
      return;
    }
    const img = this._image(s);
    const url = img.src;
    drawable(img).then((yes) => {
      // Compared by version: the store hands out a new object for the same one as soon as it is on the disk.
      const wanted = s.media === old && s.version === version; // not left, and no newer one
      if (wanted && !yes) log('viewer: a new version cannot be drawn', s.uid);
      if (!wanted || !yes) return this._forget(s, (u) => u === url);
      swap(img, (u) => u !== url);
      this._ready(s);
    });
  }

  /** Give back the addresses a slide has no more use for. */
  _forget(s, done) {
    s.urls.filter(done).forEach((u) => release(u));
    s.urls = s.urls.filter((u) => !done(u));
  }

  /** The pictures on both sides are loaded once the one on show is there and nothing moves. */
  _neighbours() {
    if (!this.on || !this.on.ready || this.mode || this.runs.size) return;
    for (const s of this.slides.values()) {
      if (s === this.on) continue;
      if (isVideo(s.media)) {
        this._unload(s); // a film that was left: one player is enough
        this._poster(s);
      } else if (!s.media && s.rec.type === 'image') this._load(s);
    }
  }

  _unload(s) {
    if (s.media) {
      halt(s.media);
      s.media.remove();
    }
    s.media = null;
    s.ready = false;
    s.pic.style.backgroundImage = '';
    s.urls.forEach(release);
    s.urls = [];
  }

  _drop(s) {
    this._unload(s);
    s.box.remove();
    this.slides.delete(s.uid);
  }

  // -------------------------------------------------------------------------------------------
  // Where it is

  /** The numbers of a picture that is shown whole, in its place. */
  _home() {
    this.mode = ''; // '' (nothing decided) | 'swipe' | 'pull' | 'pan' | 'pinch' | 'wheel' | 'none'
    this.x = 0; // the strip with the three pictures
    this.s = 1; // the picture: its point p is on the screen at t + s * p
    this.tx = 0;
    this.ty = 0;
  }

  /** Stop everything; the picture is in its place again, without an animation. */
  _stop() {
    for (const run of this.runs.values()) run.cancel();
    this.runs.clear();
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this._home();
    this._pulled(false);
    this._rest();
  }

  _measure() {
    const box = this.root.getBoundingClientRect();
    const m = this.on.media;
    const there = m && (isVideo(m) || m.naturalWidth);
    this.left = box.left;
    this.top = box.top;
    this.W = box.width;
    this.H = box.height;
    this.w = there ? m.offsetWidth : 0;
    this.h = there ? m.offsetHeight : 0;
    this.cx = this.W / 2; // what stays where it is when the zoom is corrected
    this.cy = this.H / 2;
    // The zoom at which one pixel of the picture covers one pixel of the screen.
    const full = there && m.naturalWidth ? m.naturalWidth / (this.w * (window.devicePixelRatio || 1)) : 1;
    this.near = Math.max(full, 2.5);
    this.max = Math.max(2 * full, 2.5);
  }

  /** Where the picture may lie at zoom s: centred while there is room, else without a gap at the edges. */
  _limits(s) {
    const cx = ((1 - s) * this.W) / 2;
    const cy = ((1 - s) * this.H) / 2;
    const rx = Math.max(0, (this.w * s - this.W) / 2);
    const ry = Math.max(0, (this.h * s - this.H) / 2);
    return { x: [cx - rx, cx + rx], y: [cy - ry, cy + ry] };
  }

  /** Zoom to s; the point of the picture that is at px, py stays there, as far as the limits allow. */
  _zoom(s, px, py) {
    const l = this._limits(s);
    this.tx = clamp(px - (s / this.s) * (px - this.tx), ...l.x);
    this.ty = clamp(py - (s / this.s) * (py - this.ty), ...l.y);
    this.s = s;
  }

  _paint() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this._write();
    });
  }

  /** The one place where a gesture touches the page: one transform. */
  _write() {
    if (this.mode === 'swipe') this.track.style.transform = at(this.x, 0, 1);
    else if (this.on) this.on.pic.style.transform = at(this.tx, this.ty, this.s);
  }

  _pulled(on) {
    this.root.parentElement.classList.toggle('pulled', on);
  }

  /** Give a node its final transform and let it travel there from where it is on the screen. */
  _travel(node, from, to, ms = 360, easing = EASE) {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    node.style.transform = to;
    if (from === to || calm() || !node.animate) return;
    this.root.classList.add('moving');
    const run = node.animate({ transform: [from, to] }, { duration: ms, easing });
    this.runs.set(node, run);
    run.onfinish = () => {
      if (this.runs.get(node) !== run) return;
      this.runs.delete(node);
      this._arrived();
    };
  }

  /** Something came to its place. When that was the last thing moving, the neighbours may load. */
  _arrived() {
    if (this.runs.size || this.mode) return;
    this._rest();
    this._neighbours();
  }

  /** At rest there is no layer left over: the picture is drawn into the page itself, sharp at any zoom. */
  _rest() {
    this.root.classList.remove('moving');
    this.track.style.transform = '';
    if (this.on && this.s === 1) this.on.pic.style.transform = '';
  }

  /** Stop a node that is on its way, where it is on the screen now. */
  _catch(node) {
    const run = this.runs.get(node);
    if (!run) return;
    const m = new DOMMatrix(getComputedStyle(node).transform);
    this.runs.delete(node);
    run.cancel();
    if (node === this.track) this.x = m.e;
    else [this.tx, this.ty, this.s] = [m.e, m.f, m.a];
    node.style.transform = at(m.e, m.f, m.a);
  }

  /** Bring the picture inside its limits: never smaller than whole, never closer than useful. vx, vy: speed of the finger. */
  _settle(vx = 0, vy = 0) {
    const from = at(this.tx, this.ty, this.s);
    const glide = Math.hypot(vx, vy) > 0.1 && this.s <= this.max;
    if (glide) {
      this.tx += vx * 250;
      this.ty += vy * 250;
    }
    this._zoom(clamp(this.s, 1, this.max), this.cx, this.cy);
    if (!this.zoomed) this._home();
    this.mode = '';
    this._travel(this.on.pic, from, at(this.tx, this.ty, this.s), glide ? 600 : 360, glide ? GLIDE : EASE);
    this._arrived();
  }

  _resized() {
    if (!this.on || !this.root.clientWidth || (this.s === 1 && !this.mode)) return;
    const w = this.W;
    this._measure();
    if (this.mode || w !== this.W) this._stop(); // turned: the whole picture again
    else {
      this._zoom(this.s, this.cx, this.cy);
      this._write();
    }
  }

  // -------------------------------------------------------------------------------------------
  // Fingers, mouse, trackpad

  _down(e) {
    if (!this.on || this.leaving || (e.pointerType === 'mouse' && e.button)) return;
    if (e.isPrimary) this.pointers.clear(); // left over from a gesture that the system took away
    const video = isVideo(this.on.media);
    if (this.pointers.size === 2 || (video && this._onControls(e))) return;
    this.mouse = e.pointerType === 'mouse';
    this.pointers.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: e.timeStamp, seen: [] });
    if (this.pointers.size === 1) {
      this.tap = !this.runs.size && !this.mode; // a touch that stops a moving picture is not a tap
      this.mode = '';
      this._measure();
      this._catch(this.track);
      this._catch(this.on.pic);
      if (this.x) this._begin('swipe');
      return;
    }
    this.tap = false;
    this.last = null;
    if (this.mode === 'swipe') this._back();
    if (video) {
      if (this.mode === 'pull') this._undo();
      this.mode = 'none'; // two fingers on a film are for the player
    } else this._begin('pinch');
  }

  /** The lower part of a film belongs to the player's own controls. */
  _onControls(e) {
    const r = this.on.media.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY <= r.bottom && e.clientY > r.bottom - Math.max(80, r.height / 4);
  }

  _begin(mode) {
    this.mode = mode;
    const [p, q] = this.pointers.values();
    for (const f of this.pointers.values()) {
      Object.assign(f, { x0: f.x, y0: f.y });
      try {
        this.root.setPointerCapture(f.id); // so that a mouse may leave the stage
      } catch {
        /* that finger is gone already */
      }
    }
    if (mode === 'none') return;
    this.root.classList.add('moving');
    this._pulled(mode === 'pull');
    if (mode === 'swipe') {
      this.start = { x: this._room(this.x) ? this.x : hard(this.x, this.W) };
      if (this.s !== 1) this._undo(); // it was on its way back to its place: let it finish
      this.mode = mode;
      return;
    }
    this._catch(this.on.pic);
    const { s, tx, ty } = this;
    if (mode === 'pan') {
      const l = this._limits(s);
      this.start = { x: unbend(tx, l.x, this.W), y: unbend(ty, l.y, this.H) };
      return;
    }
    // Pull and pinch hold on to a point of the picture: the one under the finger, or between the two.
    const px = (q ? (p.x + q.x) / 2 : p.x) - this.left;
    const py = (q ? (p.y + q.y) / 2 : p.y) - this.top;
    this.start = { x: (px - tx) / s, y: (py - ty) / s };
    if (q) {
      this.start.d = Math.max(20, Math.hypot(p.x - q.x, p.y - q.y));
      this.start.s = s > this.max ? this.max * (s / this.max) ** 3 : s < 1 ? s ** 2 : s;
    }
  }

  /** Is there a capture to swipe to when the strip is at x? */
  _room(x) {
    return !x || [...this.slides.values()].some((s) => s.place === (x < 0 ? 1 : -1));
  }

  _move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    p.seen.push([e.timeStamp, p.x, p.y]);
    if (p.seen.length > 12) p.seen.shift();
    const dx = p.x - p.x0;
    const dy = p.y - p.y0;
    if (!this.mode) {
      // Nothing decided yet. On a film only a clear movement counts, the rest is for the player.
      const video = isVideo(this.on.media);
      if (Math.hypot(dx, dy) < (video ? 16 : 8)) return;
      const clear = video ? 1.6 : 1;
      this.tap = false;
      this._begin(this.zoomed ? 'pan' : Math.abs(dx) > Math.abs(dy) * clear ? 'swipe' : dy > Math.abs(dx) * clear ? 'pull' : 'none');
      return;
    }
    if (this.mode === 'swipe') {
      const x = this.start.x + dx;
      this.x = this._room(x) ? x : soft(x, this.W);
    } else if (this.mode === 'pan') {
      const l = this._limits(this.s);
      this.tx = bend(this.start.x + dx, l.x, this.W);
      this.ty = bend(this.start.y + dy, l.y, this.H);
    } else if (this.mode === 'pull') {
      this.s = 1 - clamp(dy / this.H, 0, 0.7) * 0.6; // it gets smaller on the way down
      this.tx = p.x - this.left - this.s * this.start.x;
      this.ty = p.y - this.top - this.s * this.start.y;
    } else if (this.mode === 'pinch') {
      const [a, b] = this.pointers.values();
      const s = (this.start.s * Math.hypot(a.x - b.x, a.y - b.y)) / this.start.d;
      this.s = s > this.max ? this.max * (s / this.max) ** (1 / 3) : s < 1 ? Math.sqrt(Math.max(s, 0.05)) : s;
      this.cx = (a.x + b.x) / 2 - this.left;
      this.cy = (a.y + b.y) / 2 - this.top;
      this.tx = this.cx - this.s * this.start.x;
      this.ty = this.cy - this.s * this.start.y;
    } else return;
    this._paint();
  }

  /** Speed of a finger over its last tenth of a second, in px per ms. */
  _speed(p, now) {
    const first = p.seen.find(([t]) => now - t < 100);
    if (!first || now - first[0] < 8) return [0, 0];
    return [(p.x - first[1]) / (now - first[0]), (p.y - first[2]) / (now - first[0])];
  }

  _up(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size) return this._oneLeft();
    const { mode } = this;
    const [vx, vy] = this._speed(p, e.timeStamp);
    if (mode === 'swipe') {
      const d = this.x < 0 ? 1 : -1;
      const there = -d * vx; // speed towards the neighbour
      const far = Math.abs(this.x);
      if (far && this._room(this.x) && there > -0.2 && (far > this.W * 0.3 || (far > 12 && there > 0.3))) this._go(d);
      else this._back();
    } else if (mode === 'pull') {
      const far = p.y - p.y0;
      if (vy > -0.2 && (far > 110 || (far > 24 && vy > 0.5))) this._leave();
      else this._undo();
    } else if (mode === 'pan') this._settle(vx, vy);
    else if (mode || !this.tap) this._settle();
    else if (e.timeStamp - p.t0 < 350) this._tapped(p, e.timeStamp);
  }

  /** One finger of two was lifted. The other may go on moving the picture once it really moves. */
  _oneLeft() {
    const [q] = this.pointers.values();
    Object.assign(q, { x0: q.x, y0: q.y, seen: [] });
    if (this.mode !== 'pinch') return;
    this.mode = '';
    if (this.s < 1 || this.s > this.max) this._settle();
  }

  /** The system took the finger (its menu, a call, the edge of the screen): as if nothing had happened. */
  _cancel(e) {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pointers.size) return this._oneLeft();
    this.last = null;
    if (this.mode === 'swipe') this._back();
    else if (this.mode === 'pull') this._undo();
    else this._settle();
  }

  /** On to the neighbour. */
  _go(d) {
    const from = this.x + d * (this.W + GAP);
    this.hooks.step(d); // shows it, with the strip in its place again …
    this.x = 0;
    this.mode = '';
    this._travel(this.track, at(from, 0, 1), at(0, 0, 1)); // … but it comes in from where the finger left it
    this._arrived();
  }

  /** The strip goes back to the picture on show. */
  _back() {
    const from = at(this.x, 0, 1);
    this.x = 0;
    this.mode = '';
    this._travel(this.track, from, at(0, 0, 1));
    this._arrived();
  }

  /** The picture goes back to its place, whole. */
  _undo() {
    const from = at(this.tx, this.ty, this.s);
    const { x } = this;
    this._home();
    this.x = x;
    this._pulled(false);
    this._travel(this.on.pic, from, at(0, 0, 1));
    this._arrived();
  }

  /** Pulled down far enough: it falls away and the gallery is there again. */
  _leave() {
    this.mode = '';
    const sheet = this.root.parentElement;
    if (calm() || !sheet.animate) return this.hooks.close();
    this.leaving = setTimeout(() => this.hooks.close(), 170);
    this._travel(this.on.pic, at(this.tx, this.ty, this.s), at(this.tx, this.ty + 90, this.s), 170, 'ease-out');
    this.fade = sheet.animate({ opacity: [1, 0] }, { duration: 160, easing: 'ease-out', fill: 'forwards' });
  }

  _tapped(p, now) {
    const { last } = this;
    this.last = { x: p.x, y: p.y, t: now };
    if (!last || now - last.t > TAP_MS || Math.hypot(p.x - last.x, p.y - last.y) > 40 || isVideo(this.on.media)) return;
    this.last = null;
    const from = at(this.tx, this.ty, this.s);
    if (this.zoomed) this._home();
    else this._zoom(this.near, p.x - this.left, p.y - this.top);
    this._travel(this.on.pic, from, at(this.tx, this.ty, this.s));
    this._arrived();
  }

  /** A computer: the wheel, or a pinch on a trackpad, which browsers report as a wheel with ctrl. */
  _wheel(e) {
    if (!this.on || this.pointers.size || this.leaving || isVideo(this.on.media)) return;
    e.preventDefault();
    const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    this._zoomBy(Math.exp(-px * (e.ctrlKey ? 0.01 : 0.002)), e);
  }

  /** Safari on a computer reports a pinch on the trackpad this way. (On a phone the fingers themselves are followed.) */
  _gesture(e) {
    if (!this.on || this.pointers.size || this.leaving || isVideo(this.on.media)) return;
    if (e.type === 'gesturechange' && this.scale) this._zoomBy(e.scale / this.scale, e);
    this.scale = e.type === 'gestureend' ? 0 : e.scale;
  }

  _zoomBy(factor, e) {
    if (this.mode !== 'wheel') {
      this._measure();
      this._catch(this.on.pic);
      this.mode = 'wheel';
      this.root.classList.add('moving');
    }
    this._zoom(clamp(this.s * factor, 1, this.max), e.clientX - this.left, e.clientY - this.top);
    this._paint();
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.mode !== 'wheel') return;
      this.mode = '';
      if (!this.zoomed) this._home();
      this._arrived();
    }, 160);
  }
}

/** True once a picture can be drawn without a pause, false when its file cannot be read. */
const drawable = (img) => img.decode().then(() => true, () => img.naturalWidth > 0); // loaded all the same: drawn when it is needed

/** Let go of a film or a picture: nothing reads its file any more and its memory can be used again. */
function halt(media) {
  try {
    if (isVideo(media)) media.pause();
    media.removeAttribute('src');
    if (isVideo(media)) media.load();
  } catch (e) {
    log('viewer', e);
  }
}
