// Sweep panorama. As the phone turns, the middle strip of each camera frame is put next to the last one.
// How the camera moved between frames is measured from the pictures themselves (TurnTracker in motion.js),
// so no motion-sensor permission is needed.
//
// Each strip is laid down with what was measured: moved up or down, turned back against the roll of the hand,
// and matched in brightness, because the camera's exposure cannot be locked from a web page.

import { makeCanvas, freeCanvas, clamp, log, FrameLoop, even } from './util.js';
import { TurnTracker } from './motion.js';

const MAX_PIXELS = 15.5e6; // iOS canvas limit is 16.7M pixels
const MAX_HEIGHT = 1920;
const TILE = 1024; // the picture grows in pieces of this width, so a short sweep takes little memory
const FEATHER = 32; // blend width between strips (picture pixels)
const STEP = 12; // smallest strip worth laying down
const PIECE = 256; // widest part drawn at once
const ROWS = 8;
const LOOK = 320; // long side of the small picture used for measuring
const FOCAL = 0.748; // focal length / long side of the frame: 67.5 degrees, between the main cameras of iPhones (24 to 26 mm)
const LEVEL_OUT = 700; // over this many pixels a brightness or roll correction fades away again

const context = (canvas, o) => {
  const ctx = canvas.getContext('2d', o);
  if (!ctx) throw new Error('no memory for the panorama');
  return ctx;
};

export class Pano {
  /**
   * @param {HTMLVideoElement} video
   * @param {{onProgress?: Function, onWarn?: Function, onAutoStop?: Function}} hooks
   * @param {{zoom?: number, preview?: HTMLCanvasElement | null}} o zoom: of the lens in use; preview: gets a miniature of
   *        the picture while it grows
   */
  constructor(video, hooks = {}, { zoom = 1, preview = null } = {}) {
    this.video = video;
    this.hooks = hooks;
    this.zoom = zoom;
    this.preview = preview;
    this.loop = null;
    this.running = false;
    this.tiles = new Map();
  }

  start() {
    try {
      return this._start();
    } catch (e) {
      this.abort();
      throw e;
    }
  }

  _start() {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh) throw new Error('Camera not ready');
    this.vw = vw;
    this.vh = vh;
    this.H = even(Math.min(vh, MAX_HEIGHT));
    this.s = this.H / vh;
    this.fw = Math.round(vw * this.s);
    this.f = FOCAL * this.zoom * Math.max(vw, vh) * this.s;
    // At most a full circle.
    this.maxW = Math.max(this.fw * 2, Math.min(16000, Math.floor(MAX_PIXELS / this.H), Math.round(this.f * 2 * Math.PI)));

    // Two frames are held: the last one that could be placed, and the one being looked at. What is measured and
    // what is drawn is then always the same frame, also when the shutter is tapped between two frames.
    this.last = makeCanvas(vw, vh);
    this.next = makeCanvas(vw, vh);
    const gs = LOOK / Math.max(vw, vh);
    this.look = makeCanvas(Math.max(32, Math.round(vw * gs)), Math.max(32, Math.round(vh * gs)));
    this.k = this.fw / this.look.width; // picture pixels per pixel of the small picture
    this.tracker = new TurnTracker(this.look.width, this.look.height, this.f / this.k);
    this.strip = makeCanvas(PIECE, this.H);

    this.frames = 0;
    this.spent = 0;
    this.pace = 0; // how fast the phone turns, over the last quarter of a second: what blurs is the way in the picture, so times the zoom
    this.blind = 0; // for how long there has been nothing to see the movement by, in ms
    this.warned = -1e9;
    this.said = '';
    this._begin();

    this._grab(this.last);
    this.tracker.next(this._small(this.last), performance.now());
    this.running = true;
    this.loop = new FrameLoop(v, (now) => {
      const t0 = performance.now();
      try {
        this._frame(now);
      } catch (e) {
        log('pano frame', e); // no memory for another piece, most likely: keep what there is
        this._stopSelf('failed');
      }
      this.spent += performance.now() - t0;
    }).start();
    return this;
  }

  /** The picture starts with the frame in `last`; nothing swept before it counts. */
  _begin() {
    for (const tile of this.tiles.values()) freeCanvas(tile);
    this.tiles.clear();
    this.parts = []; // [left, right, top, bottom] of everything laid down: for the final crop
    this.x = 0; // middle of the camera frame in the picture; the first frame's middle is 0, 0
    this.y = 0;
    this.roll = 0; // how far the frame is turned against the picture
    this.turned = 0; // rotation since the last strip
    this.slope = 0; // how much of it the last strip took up, per pixel of width
    this.lean = { roll: 0, way: 0 }; // rotation that belongs to the sweep itself (phone tilted up or down)
    this.light = [1, 1, 1]; // what the picture is multiplied with at the newest frame's middle, to match what came before
    this.tone = [1, 1, 1]; // how much brighter the camera's pictures have become since the last strip
    this.dir = 0;
    this.edge = 0; // the picture is finished up to here
    this.placed = { x: 0, roll: 0, light: this.light }; // the frame the last strip came from
    this.farthest = 0;
    this.tip = {}; // where the farthest frame was: the picture ends with it, also if the phone went back a little
    if (this.preview) this.preview.getContext('2d').clearRect(0, 0, this.preview.width, this.preview.height);
  }

  /** Mean time per camera frame on the page's thread, in ms. */
  get cost() {
    return this.spent / Math.max(1, this.frames);
  }

  _grab(canvas) {
    context(canvas, { alpha: false }).drawImage(this.video, 0, 0, this.vw, this.vh, 0, 0, this.vw, this.vh);
  }

  _small(canvas) {
    const { width: w, height: h } = this.look;
    // Said on purpose: only this small picture is read back, the big one stays on the graphics processor.
    const ctx = context(this.look, { alpha: false, willReadFrequently: false });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, this.vw, this.vh, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  }

  _warn(text, now, urgent = false) {
    if (now - this.warned < 6000 && !(urgent && text !== this.said)) return; // one thing at a time
    this.warned = now;
    this.said = text;
    if (this.hooks.onWarn) this.hooks.onWarn(text);
  }

  _stopSelf(why) {
    if (this.hooks.onAutoStop) this.hooks.onAutoStop(why);
  }

  _frame(now) {
    if (!this.running) return;
    const v = this.video;
    if (v.videoWidth !== this.vw || v.videoHeight !== this.vh) return this._stopSelf('rotated'); // finish with what we have
    this.frames++;
    this._grab(this.next);
    const turn = this.tracker.next(this._small(this.next), now);
    if (!turn.ok) {
      if (now - this.tracker.time > 350) this._warn('Lost the thread: turn back a little', now, true);
      return;
    }
    this.blind = turn.guess ? this.blind + turn.ms : 0;
    if (this.blind > 700) this._warn('Too little detail here to follow the movement', now);

    // Content moved by (x, y), so the camera moved the opposite way. In front of a plain wall it is taken to go on as
    // before, but not for ever: the phone may have stopped.
    const dx = this.blind > 2000 ? 0 : -turn.x * this.k;
    const dy = -turn.y * this.k;
    const px = dx + this.roll * dy;
    const py = dy - this.roll * dx;
    this.x += px;
    this.y += py;
    const way = Math.abs(px);
    this.pace += ((way * this.zoom) / this.f / turn.ms - this.pace) * (1 - Math.exp(-turn.ms / 250));
    const fade = Math.exp(-way / LEVEL_OUT);
    // A phone tilted up or down sees the scene rotate steadily while it turns. That must not lean the picture; the
    // hand's own wobble is turned back.
    this.lean.roll = this.lean.roll * fade + turn.roll;
    this.lean.way = this.lean.way * fade + px;
    const steady = (this.lean.roll * this.lean.way) / (this.lean.way ** 2 + 40000);
    this.turned += turn.roll;
    this.roll = clamp((this.roll + turn.roll - steady * px) * fade, -0.05, 0.05);
    this.light = this.light.map((l, c) => clamp(1 + (l / turn.tone[c] - 1) * fade, 0.55, 1.8));
    this.tone = this.tone.map((v, c) => v * turn.tone[c]);

    const some = this.fw * 0.035;
    // Raised or lowered before the sweep, or a little the wrong way first: the sweep begins here and now.
    if (this.dir ? this.dir * this.x < -some && this.farthest < this.fw * 0.25 : Math.abs(this.y) > this.H * 0.03) {
      this._swap();
      return this._begin();
    }
    if (!this.dir) {
      if (Math.abs(this.x) < some) return;
      this.dir = this.x > 0 ? 1 : -1;
      this._first();
    }
    const ahead = this.dir * this.x;
    if (ahead >= this.farthest) {
      this._swap();
      this.farthest = ahead;
      this.tip = { x: this.x, y: this.y, roll: this.roll, light: this.light, tone: this.tone };
      if (this.dir * (this.x - this.edge) >= STEP) this._strip();
    }

    if (this.pace > 0.0009) this._warn('A little slower', now); // 50 degrees a second with the main lens
    else if (Math.abs(this.y) > this.H * 0.1 && Math.abs(this.y) > Math.abs(this.y - py)) this._warn(this.y > 0 ? 'Aim a little higher' : 'Aim a little lower', now);

    if (ahead + this.fw >= this.maxW) this._stopSelf('full');
    else if (ahead < this.farthest - this.fw * 0.6) this._stopSelf('reversed');
    else if (this.hooks.onProgress && this.frames % 2 === 0) this.hooks.onProgress({ dir: this.dir, frac: (ahead + this.fw) / this.maxW, drift: this.y / this.H });
  }

  /**
   * A frame aimed higher or lower than the first one shows the scene in another perspective: its rows are spread by this
   * factor, `y` counting from the middle of the picture.
   */
  _spread(y, aim = this.y) {
    return 1 + (y * aim) / (this.f * this.f);
  }

  _swap() {
    [this.last, this.next] = [this.next, this.last];
  }

  /** First and last row of the picture that the newest frame covers all the way between two columns (see _map). */
  _cover(from, to) {
    const { H, f, y: aim, roll } = this;
    const row = (x, edge) => {
      const y = (edge - roll * x) * Math.cos(x / f);
      return H / 2 + aim + (y * (1 + (aim / f) ** 2)) / (1 - (y * aim) / (f * f));
    };
    const [a, b] = [from - this.x, to - this.x];
    return [Math.max(row(a, -H / 2), row(b, -H / 2)), Math.min(row(a, H / 2), row(b, H / 2))];
  }

  /** The direction is known: the frame from the start becomes the beginning of the picture. */
  _first() {
    const half = Math.ceil(this.fw / 2);
    const from = this.dir > 0 ? -half : 0;
    const same = (x, y, out) => ((out[0] = x), (out[1] = y));
    // The half ahead is laid down too: the first strips fade into it.
    for (let a = -half; a < half; a += PIECE) this._draw(this.last, a, Math.min(half, a + PIECE), 0, 0, same, [PIECE, 1], 0, null, [0, this.H]);
    this.parts.push([from, from + half, 0, this.H]);
    this._show(from, from + half);
  }

  /** Where the picture just behind the newest frame's middle comes from: x, y count from that middle. */
  _map() {
    const { f, roll, slope, y: aim } = this;
    return (x, y, out) => {
      const a = x / f;
      y /= this._spread(y + aim, aim);
      out[0] = f * Math.tan(a) + x * y * slope - roll * y;
      out[1] = y / Math.cos(a) + roll * x;
    };
  }

  /** From the last strip up to the middle of the newest frame. */
  _strip() {
    const { dir, edge } = this;
    const to = Math.round(this.x);
    // The frames before and after agree along the seam if the strip takes up whatever rotation was not turned back.
    this.slope = clamp((this.turned + this.placed.roll - this.roll) / (this.x - this.placed.x), -0.7 / this.H, 0.7 / this.H);
    this._lay(edge - dir * FEATHER, to, this._map(), 48, to, this.light);
    this.edge = to;
    this.turned = 0;
    this.tone = this.tip.tone = [1, 1, 1];
    this.placed = { x: this.x, roll: this.roll, light: this.light };
    this._show(edge, to);
  }

  /** The rest of the farthest frame ends the picture, flat as the camera saw it. The turned-back roll fades out, so no corner stays empty. */
  _end() {
    Object.assign(this, this.tip);
    const { dir, edge, roll, f, y: aim } = this;
    const c = Math.hypot(1, aim / f);
    const reach = ((this.fw / 2) * Math.min(this._spread(-this.H / 2), this._spread(this.H / 2))) / c;
    const behind = this._map();
    const map = (x, y, out) => {
      if (dir * x < 0) return behind(x, y, out);
      const k = 1 / this._spread(y + aim, aim);
      out[0] = x * k * c - roll * y * k * Math.max(0, 1 - Math.abs(x) / reach);
      out[1] = y * k;
    };
    const to = dir > 0 ? Math.floor(this.x + reach) : Math.ceil(this.x - reach);
    const fade = Math.exp(-reach / LEVEL_OUT);
    this._lay(edge - dir * FEATHER, to, map, 128, this.x, this.light.map((l) => 1 + (l - 1) * fade));
  }

  /**
   * Lay the newest frame down between two edges, fading in over the first FEATHER pixels. It is bent and turned (_map) up to
   * `bent`. Its brightness starts where the strip before ended and goes over to `light`.
   */
  _lay(from, to, map, wide, bent, light) {
    const { dir } = this;
    const cover = this._cover(from, bent);
    const start = this.placed.light.map((l, c) => clamp(l / this.tone[c], 0.55, 1.8));
    const shade = { from: from + dir * FEATHER, to, start, end: light };
    for (let a = from, first = true; dir * (to - a) > 0; a += dir * PIECE, first = false) {
      const b = dir > 0 ? Math.min(to, a + PIECE) : Math.max(to, a - PIECE);
      this._draw(this.last, Math.min(a, b), Math.max(a, b), this.x, this.y, map, [wide, ROWS], first ? dir : 0, shade, cover);
    }
    this.parts.push([Math.min(shade.from, to), Math.max(shade.from, to), ...cover]);
  }

  /**
   * Draw frame content into columns [a, b) of the picture, at most PIECE wide.
   * @param {(x: number, y: number, out: number[]) => void} map picture position to frame position, both from the frame's middle
   * @param {number[]} cells the map is close to linear in a cell of this width, with so many cells one below the other;
   *        always the same number, or the small error left would jump from strip to strip
   * @param {number} soft fade in from the left (1), from the right (-1) or not at all (0)
   * @param {{from: number, to: number, start: number[], end: number[]} | null} shade factors for red, green and blue, from one
   *        column of the picture to another
   * @param {number[]} cover first and last row the frame reaches
   */
  _draw(frame, a, b, cx, cy, map, cells, soft, shade, cover) {
    const { strip, s, vw, vh, H } = this;
    const w = b - a;
    if (w <= 0) return;
    const ctx = context(strip);
    ctx.clearRect(0, 0, strip.width, H);
    ctx.imageSmoothingQuality = 'high';
    // Each cell is one plain draw. Cells overlap by a hair, which hides the joints.
    const p = [0, 0];
    const at = (x, y) => (map(x - cx, y - H / 2 - cy, p), [p[0] / s + vw / 2, p[1] / s + vh / 2]);
    const across = Math.ceil(w / cells[0]);
    const down = cells[1];
    for (let i = 0; i < across; i++) {
      const x0 = a + (w * i) / across;
      const x1 = a + (w * (i + 1)) / across;
      for (let j = 0; j < down; j++) {
        const y0 = (H * j) / down;
        const y1 = (H * (j + 1)) / down;
        const l = at(x0, (y0 + y1) / 2);
        const r = at(x1, (y0 + y1) / 2);
        const t = at((x0 + x1) / 2, y0);
        const u = at((x0 + x1) / 2, y1);
        const m = [(r[0] - l[0]) / (x1 - x0), (r[1] - l[1]) / (x1 - x0), (u[0] - t[0]) / (y1 - y0), (u[1] - t[1]) / (y1 - y0)];
        const det = m[0] * m[3] - m[1] * m[2];
        const mx = (l[0] + r[0]) / 2;
        const my = (l[1] + r[1]) / 2;
        // Frame position -> strip position.
        const q = [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
        const hw = (Math.abs(m[0]) * (x1 - x0) + Math.abs(m[2]) * (y1 - y0)) / 2 + 1.5;
        const hh = (Math.abs(m[1]) * (x1 - x0) + Math.abs(m[3]) * (y1 - y0)) / 2 + 1.5;
        const sx = Math.max(0, mx - hw);
        const sy = Math.max(0, my - hh);
        const sw = Math.min(vw, mx + hw) - sx;
        const sh = Math.min(vh, my + hh) - sy;
        if (sw <= 0 || sh <= 0) continue;
        ctx.setTransform(q[0], q[1], q[2], q[3], (x0 + x1) / 2 - a - q[0] * mx - q[2] * my, (y0 + y1) / 2 - q[1] * mx - q[3] * my);
        ctx.drawImage(frame, sx, sy, sw, sh, sx, sy, sw, sh);
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // Brightness, only where there is picture: darken by multiplying, brighten by colour-dodge (which divides).
    const top = Math.max(0, Math.ceil(cover[0]) + 1);
    const rows = Math.min(H, Math.floor(cover[1]) - 1) - top;
    if (shade && rows > 0) {
      const both = [...shade.start, ...shade.end];
      const fill = (op, level) => {
        const g = ctx.createLinearGradient(shade.from - a, 0, shade.to - a, 0);
        for (const [at, set] of [[0, shade.start], [1, shade.end]]) g.addColorStop(at, 'rgb(' + set.map((l) => Math.round(level(l) * 255)).join(',') + ')');
        ctx.globalCompositeOperation = op;
        ctx.fillStyle = g;
        ctx.fillRect(0, top, w, rows);
      };
      if (Math.min(...both) < 0.997) fill('multiply', (l) => Math.min(1, l));
      if (Math.max(...both) > 1.003) fill('color-dodge', (l) => 1 - 1 / Math.max(1, l));
    }
    if (soft) {
      const g = soft > 0 ? ctx.createLinearGradient(0, 0, FEATHER, 0) : ctx.createLinearGradient(w, 0, w - FEATHER, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, strip.width, H);
    }
    ctx.globalCompositeOperation = 'source-over';

    for (let x = a; x < b; ) {
      const n = Math.floor(x / TILE);
      const end = Math.min(b, (n + 1) * TILE);
      let tile = this.tiles.get(n);
      if (!tile) {
        tile = makeCanvas(TILE, H);
        const c = context(tile, { alpha: false });
        c.fillStyle = '#000';
        c.fillRect(0, 0, TILE, H);
        this.tiles.set(n, tile);
      }
      context(tile, { alpha: false }).drawImage(strip, x - a, 0, end - x, H, x - n * TILE, 0, end - x, H);
      x = end;
    }
  }

  /** Miniature of the picture so far: only the new part is drawn. */
  _show(from, to) {
    const view = this.preview;
    if (!view) return;
    const k = view.height / this.H;
    const zero = this.dir > 0 ? this.fw / 2 : view.width / k - this.fw / 2; // where the first frame's middle belongs
    const a = Math.max(0, Math.floor((Math.min(from, to) + zero) * k));
    const b = Math.min(view.width, Math.ceil((Math.max(from, to) + zero) * k));
    const ctx = view.getContext('2d');
    for (let x = a / k - zero, end = b / k - zero; x < end - 0.01; ) {
      const n = Math.floor((x + 0.01) / TILE);
      const stop = Math.min(end, (n + 1) * TILE);
      const tile = this.tiles.get(n);
      if (tile) ctx.drawImage(tile, x - n * TILE, 0, stop - x, this.H, (x + zero) * k, 0, (stop - x) * k, view.height);
      x = stop;
    }
  }

  /**
   * The largest part without empty edges. The hand never sweeps perfectly level; where it slipped only at one end, a bit of
   * width is given up instead of height everywhere.
   */
  _crop() {
    const { H } = this;
    const parts = this.parts.slice().sort((p, q) => p[0] - q[0]);
    let best = { area: 0 };
    for (let i = 0; i < parts.length; i++) {
      let top = 0;
      let bottom = H;
      for (let j = i; j < parts.length; j++) {
        top = Math.max(top, Math.ceil(parts[j][2]) + 1);
        bottom = Math.min(bottom, Math.floor(parts[j][3]) - 1);
        const area = (parts[j][1] - parts[i][0]) * (bottom - top);
        if (area > best.area && bottom > top) best = { area, x0: parts[i][0], x1: parts[j][1], top, bottom };
      }
    }
    return best;
  }

  /**
   * Finish the sweep. Returns the stitched canvas, or null if the camera never really moved.
   */
  stop() {
    if (!this.running) return null;
    this.running = false;
    if (this.loop) this.loop.stop();
    if (!this.dir) {
      this.abort();
      return null;
    }
    try {
      this._end();
    } catch (e) {
      log('pano end', e); // the picture then ends at the last strip
    }
    for (const c of [this.last, this.next, this.strip, this.look]) freeCanvas(c);
    try {
      const { x0, x1, top, bottom } = this._crop();
      const w = Math.max(16, (x1 - x0) & ~1);
      const h = Math.max(16, (bottom - top) & ~1);
      const out = makeCanvas(w, h);
      const ctx = context(out, { alpha: false });
      for (const [n, tile] of this.tiles) {
        ctx.drawImage(tile, n * TILE - x0, -top);
        freeCanvas(tile); // never the whole picture twice
      }
      log('pano done', { w, h, of: this.H, frames: this.frames, strips: this.parts.length, dir: this.dir });
      return out;
    } finally {
      this.abort();
    }
  }

  abort() {
    this.running = false;
    if (this.loop) this.loop.stop();
    for (const c of [this.last, this.next, this.strip, this.look]) freeCanvas(c);
    for (const tile of this.tiles.values()) freeCanvas(tile);
    this.tiles.clear();
  }
}
