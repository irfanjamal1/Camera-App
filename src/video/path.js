// The camera's path: measured from the motion of the tiles, smoothed, and turned into a correction per frame.
//
// A frame-to-frame motion is a similarity (shift, rotation, scale) written as four numbers {a, b, x, y}:
//   p' = (a * p.x - b * p.y + x,  b * p.x + a * p.y + y)      p: pixels from the middle of the picture
// It leads from a place in the new frame to the same place in the frame before.

export const STILL = { a: 1, b: 0, x: 0, y: 0 };

/** First q, then p. */
export const then = (p, q) => ({ a: p.a * q.a - p.b * q.b, b: p.b * q.a + p.a * q.b, x: p.a * q.x - p.b * q.y + p.x, y: p.b * q.x + p.a * q.y + p.y });

export function inverse(m) {
  const k = m.a * m.a + m.b * m.b;
  const a = m.a / k;
  const b = -m.b / k;
  return { a, b, x: -(a * m.x - b * m.y), y: -(b * m.x + a * m.y) };
}

/**
 * The motion of the whole picture from the motion of its tiles. Tiles that disagree (moving things, wrong
 * matches) lose their say, so a subject may cover almost half of the picture.
 * @param {{n: number, x: Float32Array, y: Float32Array, dx: Float32Array, dy: Float32Array, w: Float32Array}} t tiles, from the middle
 * @param {object[]} guesses motions to start from besides the median: none, and the one before
 * @returns {{m: object, share: number, spread: number}} share: part of the picture that moves this way
 */
export function fit(t, guesses = [STILL], tolerance = 0.6) {
  let total = 0;
  for (let i = 0; i < t.n; i++) total += t.w[i];
  if (!(total > 0)) return { m: STILL, share: 0, spread: 0 };
  let best = null;
  for (const start of [median(t), ...guesses]) {
    let m = start;
    let sum = 0;
    // wide at first, then only what fits
    for (const width of [8, 4, 2, 1, 1, 1]) {
      const c = (tolerance * width) ** 2;
      const r = solve(t, m, c);
      if (!r) break;
      m = r.m;
      sum = r.sum;
    }
    if (!best || sum > best.sum * 1.05) best = { m, sum };
  }
  return { m: best.m, share: best.sum / total };
}

/** One round of weighted least squares around motion m; c: square of the distance at which a tile counts half. */
function solve(t, m, c) {
  let s = 0, sx = 0, sy = 0, su = 0, sv = 0, sr = 0, sa = 0, sb = 0, sum = 0;
  for (let i = 0; i < t.n; i++) {
    if (!t.w[i]) continue;
    const x = t.x[i], y = t.y[i], u = x + t.dx[i], v = y + t.dy[i];
    const ex = m.a * x - m.b * y + m.x - u, ey = m.b * x + m.a * y + m.y - v;
    const q = c / (c + ex * ex + ey * ey);
    const w = t.w[i] * q * q;
    sum += w;
    s += w; sx += w * x; sy += w * y; su += w * u; sv += w * v;
    sr += w * (x * x + y * y);
    sa += w * (x * u + y * v);
    sb += w * (x * v - y * u);
  }
  if (!(s > 1e-6)) return null;
  const mx = sx / s, my = sy / s, mu = su / s, mv = sv / s;
  const r = sr / s - mx * mx - my * my;
  if (!(r > 1)) return { m: { a: 1, b: 0, x: mu - mx, y: mv - my }, sum };
  const a = (sa / s - mx * mu - my * mv) / r;
  const b = (sb / s - mx * mv + my * mu) / r;
  return { m: { a, b, x: mu - a * mx + b * my, y: mv - b * mx - a * my }, sum };
}

function median(t) {
  const px = [], py = [];
  for (let i = 0; i < t.n; i++) if (t.w[i]) (px.push(t.dx[i]), py.push(t.dy[i]));
  px.sort((a, b) => a - b);
  py.sort((a, b) => a - b);
  return { a: 1, b: 0, x: px[px.length >> 1], y: py[py.length >> 1] };
}

/**
 * The calmest curve through c that never leaves c +- limit: least change of speed first, least speed second, and a
 * weak pull towards c. Solved exactly: the places where the curve touches its limit are found in a few rounds.
 * @param {number[]} c where the camera was, frame by frame; the curve is wanted for the same frames
 * @param {number[]} limit
 * @param {number[]} step time since the frame before, in thirtieths of a second
 * @param {number[] | null} past the curve one and two frames earlier; null: the clip starts here
 * @param {number} last time between those two
 */
export function calm(c, limit, step, past, last = 1, { speed = 0.01, pull = 3e-5 } = {}) {
  const n = c.length;
  const d0 = new Float64Array(n).fill(pull);
  const d1 = new Float64Array(n);
  const d2 = new Float64Array(n);
  const q = new Float64Array(n);
  for (let i = 0; i < n; i++) q[i] = pull * c[i];
  // Add weight * (sum of k[j] * s[i - j])^2; what lies before the first frame is known and goes to the right side.
  const add = (i, k, weight) => {
    if (i - k.length + 1 < 0 && !past) return;
    for (let a = 0; a < k.length; a++) {
      if (i - a < 0) continue;
      for (let b = 0; b < k.length; b++) {
        const v = weight * k[a] * k[b];
        if (i - b < 0) q[i - a] -= v * past[b - i - 1];
        else if (a === b) d0[i - a] += v;
        else if (b === a + 1) d1[i - a] += v; // d1[i]: i with i - 1
        else if (b === a + 2) d2[i - a] += v;
      }
    }
  };
  for (let i = 0; i < n; i++) {
    const h = step[i];
    const g = i ? step[i - 1] : last;
    add(i, [1 / h, -1 / h], speed);
    add(i, [2 / (h * (h + g)), -2 / (h * g), 2 / (g * (h + g))], 1);
  }
  const at = new Int8Array(n); // 1: held at the upper limit, -1: at the lower one
  let x = null;
  for (let round = 0; round < 40; round++) {
    x = banded(d0, d1, d2, q, at, c, limit);
    let worst = 0, which = -1, to = 0, changed = false;
    for (let i = 0; i < n; i++) {
      let want = 0, by = 0;
      if (at[i]) {
        // does the limit still have to hold it back?
        by = -at[i] * (q[i] - (d0[i] * x[i] + (i ? d1[i] * x[i - 1] : 0) + (i > 1 ? d2[i] * x[i - 2] : 0) + (i + 1 < n ? d1[i + 1] * x[i + 1] : 0) + (i + 2 < n ? d2[i + 2] * x[i + 2] : 0)));
        want = by > 1e-12 ? 0 : at[i];
      } else {
        by = Math.abs(x[i] - c[i]) - limit[i];
        want = by > 1e-9 ? Math.sign(x[i] - c[i]) : 0;
      }
      if (want === at[i]) continue;
      if (round < 6) ((at[i] = want), (changed = true));
      else if (by > worst) ((worst = by), (which = i), (to = want)); // going in circles: one change at a time
    }
    if (which >= 0) ((at[which] = to), (changed = true));
    if (!changed) break;
  }
  return x.map((v, i) => Math.min(c[i] + limit[i], Math.max(c[i] - limit[i], v)));
}

/** Symmetric system with two side diagonals; rows held at a limit are taken out. */
function banded(d0, d1, d2, q, at, c, limit) {
  const n = d0.length;
  const D = new Float64Array(n), a = new Float64Array(n), b = new Float64Array(n), x = new Float64Array(n);
  const fixed = (i) => c[i] + at[i] * limit[i];
  for (let i = 0; i < n; i++) {
    let r = q[i], p1 = i ? d1[i] : 0, p2 = i > 1 ? d2[i] : 0, p0 = d0[i];
    if (at[i]) ((r = fixed(i)), (p0 = 1), (p1 = p2 = 0));
    else {
      if (p1 && at[i - 1]) ((r -= p1 * fixed(i - 1)), (p1 = 0));
      if (p2 && at[i - 2]) ((r -= p2 * fixed(i - 2)), (p2 = 0));
      if (i + 1 < n && at[i + 1]) r -= d1[i + 1] * fixed(i + 1);
      if (i + 2 < n && at[i + 2]) r -= d2[i + 2] * fixed(i + 2);
    }
    // L D L': b[i], a[i] are the entries left of the diagonal
    b[i] = i > 1 ? p2 / D[i - 2] : 0;
    a[i] = i ? (p1 - (i > 1 ? b[i] * D[i - 2] * a[i - 1] : 0)) / D[i - 1] : 0;
    D[i] = p0 - (i ? a[i] * a[i] * D[i - 1] : 0) - (i > 1 ? b[i] * b[i] * D[i - 2] : 0);
    x[i] = r - (i ? a[i] * x[i - 1] : 0) - (i > 1 ? b[i] * x[i - 2] : 0);
  }
  for (let i = 0; i < n; i++) x[i] /= D[i];
  for (let i = n - 1; i >= 0; i--) x[i] -= (i + 1 < n ? a[i + 1] * x[i + 1] : 0) + (i + 2 < n ? b[i + 2] * x[i + 2] : 0);
  return x;
}

const ZOOM = 1.05; // for every hand-held clip, so there is room before the first sway
/** The crop changes so slowly, and starts and stops so gently, that nobody sees it. Per thirtieth of a second. */
const glide = ({ zoom, speed }, target, step) => {
  const want = Math.min(0.0012, Math.max(-0.0001, (target - zoom) / 15));
  const v = speed + Math.min(0.00005 * step, Math.max(-0.00005 * step, want - speed));
  return { zoom: zoom + v * step, speed: v };
};

/** Collects the motion of each frame and hands out the correction once enough of the path ahead is known. */
export class Path {
  /** @param {{look?: number, crop?: number, turn?: number}} o frames to look ahead, largest share cut off, largest rotation */
  constructor(w, h, { look = 15, crop = 0.1, turn = 0.02, base = ZOOM } = {}) {
    Object.assign(this, { w, h, look, turn, base, most: 1 / (1 - crop) });
    this.m = []; // motion of every frame towards the one before
    this.step = []; // time since the frame before, in thirtieths of a second
    this.far = []; // how far the corners went in the last nine frames
    this.done = 0;
    this.ended = false;
    this.crop = null; // {zoom, speed}
    this.past = null; // the calm path at the last two frames, seen from the last one
  }

  add(m, step = 1) {
    // A tenth of a pixel in the corners is measuring noise. Up to half a pixel can be, if the camera stands still otherwise:
    // on a tripod nothing may move at all, and small errors would add up.
    const far = Math.max(Math.abs((m.a - 1) * this.w) + Math.abs(m.b * this.h) + 2 * Math.abs(m.x), Math.abs((m.a - 1) * this.h) + Math.abs(m.b * this.w) + 2 * Math.abs(m.y)) / 2;
    this.far.push(far);
    if (this.far.length > 9) this.far.shift();
    const usual = this.far.slice().sort((a, b) => a - b)[this.far.length >> 1];
    const unit = 0.1 * Math.max(1, this.h / 1080);
    this.m.push(this.m.length && (far > 5 * unit || (far > unit && usual > unit)) ? m : STILL);
    this.step.push(Math.min(6, Math.max(0.3, step)));
  }

  /** @returns {{a: number, b: number, x: number, y: number, zoom: number} | null} from output to input pixels, from the middle; null: not yet */
  next() {
    const i = this.done;
    const n = Math.min(this.look + 1, this.m.length - i);
    if (n < 1 || (n <= this.look && !this.ended)) return null;
    this.done++;
    const { w, h } = this;
    // everything as seen from frame i
    const back = i ? inverse(this.m[i]) : STILL;
    const past = this.past && this.past.map((s) => numbers(then(back, s)));
    const now = [];
    for (let k = 0, t = STILL; k < n; k++) now.push(numbers((t = k ? then(t, this.m[i + k]) : t)));
    const step = this.step.slice(i, i + n);
    const curve = (key, limit) => calm(now.map((s) => s[key]), limit, step, past && past.map((s) => s[key]), i ? this.step[i - 1] : 1);
    // The crop may still grow until then. Rotation and size stay within it: after a rest on a tripod there is no room at first.
    let grown = this.crop;
    const ahead = now.map((s, k) => (grown ? Math.min(this.most, (grown = glide(grown, this.most + 0.02, step[k])).zoom) : this.most));
    const slim = Math.min(w, h) / Math.max(w, h);
    const turn = curve('turn', ahead.map((zoom) => Math.min(this.turn, 0.8 * (zoom - 1) * slim)));
    const size = curve('size', ahead.map((zoom) => Math.min(0.015, 0.2 * (zoom - 1))));
    // what the crop leaves for shifts, after rotation
    const need = now.map((s, k) => {
      const c = Math.cos(turn[k] - s.turn), d = Math.abs(Math.sin(turn[k] - s.turn)), r = Math.exp(size[k] - s.size) / 2;
      return { x: r * (c * w + d * h), y: r * (d * w + c * h) };
    });
    const room = (k, zoom, axis, full) => Math.max(0, full / 2 - need[k][axis] / zoom);
    const x = curve('x', now.map((s, k) => room(k, ahead[k], 'x', w) * Math.exp(s.size)));
    const y = curve('y', now.map((s, k) => room(k, ahead[k], 'y', h) * Math.exp(s.size)));
    let zoom = 1;
    now.forEach((s, k) => {
      const r = Math.exp(-s.size);
      zoom = Math.max(zoom, need[k].x / (w / 2 - Math.abs(x[k] - s.x) * r), need[k].y / (h / 2 - Math.abs(y[k] - s.y) * r));
    });
    if (zoom > 1.0002) zoom = Math.max(this.base, 1 + (zoom - 1) * 1.25, this.guess(i, n)); // a little in reserve
    this.crop = this.crop ? glide(this.crop, Math.min(this.most, zoom), step[0]) : { zoom, speed: 0 };
    zoom = this.crop.zoom = Math.min(this.most, Math.max(1, this.crop.zoom));
    const clip = (v, m) => Math.min(m, Math.max(-m, v));
    const s = similarity({ turn: turn[0], size: size[0], x: clip(x[0], room(0, zoom, 'x', w)), y: clip(y[0], room(0, zoom, 'y', h)) });
    const before = this.past ? then(back, this.past[0]) : similarity({ turn: 2 * turn[0] - (turn[1] || 0), size: 2 * size[0] - (size[1] || 0), x: 2 * x[0] - (x[1] || 0), y: 2 * y[0] - (y[1] || 0) });
    this.past = [s, before];
    // Less than a fifth of a pixel at the edge is measuring noise: a tripod shot is left exactly as it is.
    if (zoom < 1.0002) return { ...STILL, zoom: 1 };
    return { a: s.a / zoom, b: s.b / zoom, x: s.x, y: s.y, zoom };
  }

  /**
   * The crop a hand this unsteady will need: a sway is about seventeen times as large as the change from frame to frame.
   * The calmer half counts, so the touch that started the recording on a tripod does not cost a crop.
   */
  guess(i, n) {
    const from = Math.max(1, i);
    const half = (i + n - from) >> 1;
    if (half < 3) return 1;
    return Math.min(this.unrest(from, half), this.unrest(from + half, half));
  }

  unrest(from, count) {
    let zoom = 1;
    for (const [side, of] of [[this.w, (m) => m.x], [this.h, (m) => m.y], [this.h, (m) => (m.b * this.w) / 2]]) {
      let sum = 0, squares = 0;
      for (let k = from; k < from + count; k++) {
        const v = of(this.m[k]) / this.step[k];
        sum += v;
        squares += v * v;
      }
      const sway = 34 * Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2));
      zoom += 1 / Math.max(0.5, 1 - sway / side) - 1;
    }
    return zoom;
  }
}

const numbers = (m) => ({ turn: Math.atan2(m.b, m.a), size: Math.log(m.a * m.a + m.b * m.b) / 2, x: m.x, y: m.y });
const similarity = (n) => ({ a: Math.exp(n.size) * Math.cos(n.turn), b: Math.exp(n.size) * Math.sin(n.turn), x: n.x, y: n.y });
