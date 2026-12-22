// Translation estimation between two frames (block matching, coarse to fine).
// Shared by Pano (how far the camera moved) and Night (aligning hand-held frames).
//
// Convention: estimate (dx, dy) such that  cur(x + dx, y + dy) ~= ref(x, y).

/** Average-pool a single-channel image by an integer factor. */
export function downsample(src, w, h, f) {
  const ow = Math.floor(w / f);
  const oh = Math.floor(h / f);
  const out = new Float32Array(ow * oh);
  const inv = 1 / (f * f);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) {
        const row = (y * f + j) * w + x * f;
        for (let i = 0; i < f; i++) s += src[row + i];
      }
      out[y * ow + x] = s * inv;
    }
  }
  return { data: out, w: ow, h: oh };
}

/** Luma plane (Float32) from RGBA bytes, optionally average-pooled by `f`. */
export function grayFromRGBA(rgba, w, h, f = 1) {
  const ow = Math.floor(w / f);
  const oh = Math.floor(h / f);
  const out = new Float32Array(ow * oh);
  if (f === 1) {
    for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    return { data: out, w: ow, h: oh };
  }
  const inv = 1 / (f * f);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) {
        let p = ((y * f + j) * w + x * f) * 4;
        for (let i = 0; i < f; i++, p += 4) s += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      }
      out[y * ow + x] = s * inv;
    }
  }
  return { data: out, w: ow, h: oh };
}

/**
 * Mean squared difference between ref and cur shifted by (dx, dy), over a fixed inner window
 * (so every candidate shift is scored on the same reference pixels).
 */
function sad(ref, cur, w, h, dx, dy, mx, my, step) {
  let sum = 0;
  let n = 0;
  for (let y = my; y < h - my; y += step) {
    const r = y * w;
    const c = (y + dy) * w + dx;
    for (let x = mx; x < w - mx; x += step) {
      const d = ref[r + x] - cur[c + x];
      sum += d * d;
      n++;
    }
  }
  return n ? sum / n : Infinity;
}

/**
 * Exhaustive search around (cx, cy) with radius (rx, ry).
 * Returns the best integer shift, its score, and the full score grid (for sub-pixel refinement).
 */
export function searchShift(ref, cur, w, h, cx, cy, rx, ry, step = 1) {
  const mx = Math.min(Math.floor(w / 2) - 2, Math.abs(cx) + rx + 1);
  const my = Math.min(Math.floor(h / 2) - 2, Math.abs(cy) + ry + 1);
  let best = Infinity;
  let bx = cx;
  let by = cy;
  const gw = rx * 2 + 1;
  const grid = new Float32Array(gw * (ry * 2 + 1));
  for (let dy = cy - ry; dy <= cy + ry; dy++) {
    for (let dx = cx - rx; dx <= cx + rx; dx++) {
      let s;
      if (Math.abs(dx) > mx || Math.abs(dy) > my) s = Infinity;
      else s = sad(ref, cur, w, h, dx, dy, mx, my, step);
      grid[(dy - cy + ry) * gw + (dx - cx + rx)] = s;
      if (s < best) {
        best = s;
        bx = dx;
        by = dy;
      }
    }
  }
  return { dx: bx, dy: by, score: best, grid, gw, rx, ry, cx, cy };
}

/**
 * Sub-pixel refinement. Near its minimum the squared-difference surface is a 2-D quadratic, usually
 * elongated along the image's dominant texture direction, so the fit includes the cross term.
 */
export function subPixel(res) {
  const { grid, gw, rx, ry, cx, cy } = res;
  const ix = res.dx - cx + rx;
  const iy = res.dy - cy + ry;
  const gh = ry * 2 + 1;
  if (ix < 1 || iy < 1 || ix > gw - 2 || iy > gh - 2) return { dx: res.dx, dy: res.dy };
  const at = (x, y) => grid[(iy + y) * gw + ix + x];
  const c = at(0, 0);
  const l = at(-1, 0);
  const r = at(1, 0);
  const u = at(0, -1);
  const d = at(0, 1);
  const ul = at(-1, -1);
  const ur = at(1, -1);
  const dl = at(-1, 1);
  const dr = at(1, 1);
  if (![l, r, u, d, ul, ur, dl, dr].every(Number.isFinite)) return { dx: res.dx, dy: res.dy };
  const fxx = l - 2 * c + r;
  const fyy = u - 2 * c + d;
  const fxy = (dr - ur - dl + ul) / 4;
  const fx = (r - l) / 2;
  const fy = (d - u) / 2;
  const det = fxx * fyy - fxy * fxy;
  let ox = 0;
  let oy = 0;
  if (det > 1e-9 && fxx > 0 && fyy > 0) {
    ox = -(fyy * fx - fxy * fy) / det;
    oy = -(fxx * fy - fxy * fx) / det;
  } else {
    if (fxx > 1e-9) ox = -fx / fxx;
    if (fyy > 1e-9) oy = -fy / fyy;
  }
  const lim = 0.75;
  ox = Math.max(-lim, Math.min(lim, ox));
  oy = Math.max(-lim, Math.min(lim, oy));
  return { dx: res.dx + ox, dy: res.dy + oy };
}

/**
 * Two-level shift estimate for a pair of gray images of equal size.
 * @param {{rx: number, ry: number, coarse?: number, hint?: {dx: number, dy: number}}} o search radius in full-res pixels
 * @returns {{dx: number, dy: number, score: number, flat: number, mean: number, contrast: number}}
 *          `flat` is the score at zero shift; `contrast` is how far the best match stands out from
 *          nearby shifts (small on texture-less scenes, where the estimate cannot be trusted).
 */
export function estimateShift(ref, cur, w, h, o) {
  const f = o.coarse || 4;
  const a = downsample(ref, w, h, f);
  const b = downsample(cur, w, h, f);
  const hint = o.hint || { dx: 0, dy: 0 };
  const c = searchShift(
    a.data,
    b.data,
    a.w,
    a.h,
    Math.round(hint.dx / f),
    Math.round(hint.dy / f),
    Math.ceil(o.rx / f),
    Math.ceil(o.ry / f),
    1
  );
  const step = w * h > 60000 ? 2 : 1;
  const fine = searchShift(ref, cur, w, h, c.dx * f, c.dy * f, f, f, step);
  const sp = subPixel(fine);
  const mx = Math.min(Math.floor(w / 2) - 2, Math.abs(fine.dx) + 2);
  const my = Math.min(Math.floor(h / 2) - 2, Math.abs(fine.dy) + 2);
  const flat = sad(ref, cur, w, h, 0, 0, mx, my, step);
  // How much the best match stands out from its neighbourhood. Near zero on texture-less scenes,
  // where the estimate is meaningless.
  let sum = 0;
  let n = 0;
  for (let i = 0; i < fine.grid.length; i++) {
    if (Number.isFinite(fine.grid[i])) {
      sum += fine.grid[i];
      n++;
    }
  }
  const mean = n ? sum / n : fine.score;
  return { dx: sp.dx, dy: sp.dy, ix: fine.dx, iy: fine.dy, score: fine.score, flat, mean, contrast: mean - fine.score };
}

// ---------------------------------------------------------------------------------------------
// How the camera turned between two pictures (Pano).
//
// Turning a camera does not shift its picture evenly: things near the edge move further than things in the
// middle. A plain shift is therefore off by several percent, which shows as repeated or missing slivers at every
// seam. Here the picture is matched with the movement a turning pinhole camera really causes: sideways, up or
// down, and a roll of the hand. Exposure may change meanwhile, and moving people are given little weight.

const mul3 = (A, B) => {
  const C = new Float64Array(9);
  for (let i = 0; i < 9; i += 3) for (let j = 0; j < 3; j++) C[i + j] = A[i] * B[j] + A[i + 1] * B[j + 3] + A[i + 2] * B[j + 6];
  return C;
};
const turned = (A) => Float64Array.of(A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]);
const NONE = () => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);

/** Rotation by the vector (x, y, z), in radians. */
function rotation(x, y, z) {
  const a = Math.hypot(x, y, z);
  const s = a > 1e-9 ? Math.sin(a) / a : 1;
  const c = a > 1e-9 ? (1 - Math.cos(a)) / (a * a) : 0.5;
  return Float64Array.of(
    1 - c * (y * y + z * z), c * x * y - s * z, c * x * z + s * y,
    c * x * y + s * z, 1 - c * (x * x + z * z), c * y * z - s * x,
    c * x * z - s * y, c * y * z + s * x, 1 - c * (x * x + y * y)
  );
}

/** The rotation vector of R (for the small turns between frames). */
function rotationOf(R) {
  const x = (R[7] - R[5]) / 2;
  const y = (R[2] - R[6]) / 2;
  const z = (R[3] - R[1]) / 2;
  const s = Math.hypot(x, y, z);
  const k = s > 1e-9 ? Math.asin(Math.min(1, s)) / s : 1;
  return [x * k, y * k, z * k];
}

/** Light 3x3 blur: calms noise and the jaggies of the reduced picture, both of which mislead the match. */
function soften(src, w, h, out) {
  for (let y = 0; y < h; y++) {
    const a = Math.max(0, y - 1) * w;
    const b = y * w;
    const c = Math.min(h - 1, y + 1) * w;
    let l = src[a] + 2 * src[b] + src[c];
    let m = l;
    for (let x = 0; x < w; x++) {
      const x1 = x + 1 < w ? x + 1 : x;
      const r = src[a + x1] + 2 * src[b + x1] + src[c + x1];
      out[b + x] = (l + 2 * m + r) / 16;
      l = m;
      m = r;
    }
  }
  return out;
}

/** The points of the reference picture that are compared, at one picture size. */
class Points {
  constructor(w, h, f, stepX, stepY) {
    Object.assign(this, { w, h, f });
    this.cx = (w - 1) / 2;
    this.cy = (h - 1) / 2;
    this.lever = h / 4; // roll is counted in pixels at this distance from the centre
    this.usual = 1; // mean difference that is left when pictures match: noise, mostly. Soon learned
    const mx = Math.max(2, Math.round(w * 0.08));
    const at = [];
    for (let y = 2; y < h - 2; y += stepY) for (let x = mx; x < w - mx; x += stepX) at.push(y * w + x);
    const n = (this.n = at.length);
    this.at = Int32Array.from(at);
    for (const k of ['x', 'y', 'v', 'jx', 'jy', 'jr', 'near']) this[k] = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      this.x[k] = (at[k] % w) - this.cx;
      this.y[k] = Math.floor(at[k] / w) - this.cy;
      // The seams lie in the middle of the picture, so the match has to be best there. It also makes a
      // slightly wrong field of view harmless.
      this.near[k] = 1 - 0.85 * (this.x[k] / (w / 2)) ** 2;
    }
  }

  reference(g) {
    const { at, x, y, v, jx, jy, jr, near, w, f, lever } = this;
    const k = 1 / (f * f);
    let s = 0;
    let sn = 0;
    for (let i = 0; i < this.n; i++) {
      const p = at[i];
      const gx = (g[p + 1] - g[p - 1]) / 2;
      const gy = (g[p + w] - g[p - w]) / 2;
      const xy = x[i] * y[i] * k;
      v[i] = g[p];
      jx[i] = gx * (1 + x[i] * x[i] * k) + gy * xy;
      jy[i] = gy * (1 + y[i] * y[i] * k) + gx * xy;
      jr[i] = (gy * x[i] - gx * y[i]) / lever;
      s += near[i] * v[i];
      sn += near[i];
    }
    const mean = s / sn;
    let d = 0;
    for (let i = 0; i < this.n; i++) d += near[i] * Math.abs(v[i] - mean);
    this.spread = d / sn; // contrast of the picture: what a wrong match would cost
  }

  /**
   * Improve R (turn from the reference to `cur`). `expect` is the turn foreseen from the movement so far; it decides
   * only where the picture itself gives nothing to hold on to, as over the sea or in front of a plain wall.
   */
  fit(cur, R, expect, light, rounds) {
    const { w, h, f, cx, cy, n, x, y, v, jx, jy, jr, near, lever } = this;
    const back = turned(expect);
    let { gain, offset } = light;
    let limit = 900; // squared brightness difference from which a point counts half
    // Never more than what earlier matches left. While the pictures are still apart nearly everything differs, and taking
    // that for noise would let the expected turn win over the picture.
    const most = 1.6 * (1.2 * this.usual + 0.1) ** 2;
    let noise = most;
    let miss = Infinity;
    let seen = 0;
    let guess = false;
    for (let round = 0; round < rounds; round++) {
      const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = R;
      const f2 = r2 * f;
      const f5 = r5 * f;
      const f8 = r8 * f;
      let a11 = 0, a12 = 0, a13 = 0, a22 = 0, a23 = 0, a33 = 0, b1 = 0, b2 = 0, b3 = 0;
      let sw = 0, sv = 0, sc = 0, svv = 0, scc = 0, sad = 0, sn = 0;
      for (let i = 0; i < n; i++) {
        const X = x[i];
        const Y = y[i];
        const z = f / (r6 * X + r7 * Y + f8);
        const px = (r0 * X + r1 * Y + f2) * z + cx;
        const py = (r3 * X + r4 * Y + f5) * z + cy;
        if (!(px >= 0 && py >= 0 && px < w - 1 && py < h - 1)) continue;
        const ix = px | 0;
        const iy = py | 0;
        const p = iy * w + ix;
        const ax = px - ix;
        const top = cur[p] + (cur[p + 1] - cur[p]) * ax;
        const low = cur[p + w] + (cur[p + w + 1] - cur[p + w]) * ax;
        const c = top + (low - top) * (py - iy);
        const e = (c - offset) / gain - v[i];
        const k = near[i];
        const t = k / (1 + (e * e) / limit);
        sad += k * Math.abs(e);
        sn += k;
        const g1 = t * jx[i];
        const g2 = t * jy[i];
        const g3 = t * jr[i];
        a11 += g1 * jx[i];
        a12 += g1 * jy[i];
        a13 += g1 * jr[i];
        a22 += g2 * jy[i];
        a23 += g2 * jr[i];
        a33 += g3 * jr[i];
        b1 += g1 * e;
        b2 += g2 * e;
        b3 += g3 * e;
        sw += t;
        sv += t * v[i];
        svv += t * v[i] * v[i];
        sc += t * c;
        scc += t * c * c;
      }
      seen = sn;
      if (sw < 1) break;
      miss = sad / sn;
      // Noise has slopes too, and they pretend to know the movement. The pull towards the expected turn is nothing
      // against real detail and takes over where there is only noise, for each direction on its own.
      const [ex, ey, ez] = rotationOf(mul3(back, R));
      const blind = (0.4 * noise * sw) ** 2;
      const h1 = blind / (a11 + 1);
      const h2 = blind / (a22 + 1);
      const h3 = blind / (a33 + 1);
      guess = h1 > a11;
      a11 += h1;
      a22 += h2;
      a33 += h3;
      b1 += h1 * ey * f;
      b2 -= h2 * ex * f;
      b3 += h3 * ez * lever;
      const c11 = a22 * a33 - a23 * a23;
      const c12 = a13 * a23 - a12 * a33;
      const c13 = a12 * a23 - a13 * a22;
      const det = a11 * c11 + a12 * c12 + a13 * c13;
      if (!(Math.abs(det) > 1e-12)) break;
      const c22 = a11 * a33 - a13 * a13;
      const c23 = a12 * a13 - a11 * a23;
      const c33 = a11 * a22 - a12 * a12;
      const m1 = (c11 * b1 + c12 * b2 + c13 * b3) / det;
      const m2 = (c12 * b1 + c22 * b2 + c23 * b3) / det;
      const m3 = (c13 * b1 + c23 * b2 + c33 * b3) / det;
      R.set(mul3(R, rotation(m2 / f, -m1 / f, -m3 / lever)));
      const vv = svv / sw - (sv / sw) ** 2;
      const cc = scc / sw - (sc / sw) ** 2;
      gain = Math.min(3, Math.max(0.33, vv > 20 ? Math.sqrt(cc / vv) : sc / Math.max(1, sv)));
      offset = sc / sw - (gain * sv) / sw;
      noise = Math.min(most, Math.max(0.1, 1.6 * miss * miss));
      limit = Math.max(30, 14 * miss * miss);
      if (Math.abs(m1) + Math.abs(m2) + Math.abs(m3) < 0.015) break;
    }
    light.gain = gain;
    light.offset = offset;
    return { miss, seen, guess };
  }

  /** A match was accepted. One bad picture must not change what counts as usual, nor the same picture twice (nothing is left then). */
  learn(miss) {
    this.usual = Math.max(0.5, Math.min(miss, this.usual * 1.5 + 0.2));
  }

  /** Where is the reference in `cur`? Tries every shift; for picking up the thread again. Null if no place stands out. */
  search(cur, light) {
    const { w, h, at, v, n, x, y } = this;
    const rx = Math.floor(w * 0.45);
    const ry = Math.floor(h * 0.2);
    let best = Infinity;
    let bx = 0;
    let by = 0;
    let sum = 0;
    let tried = 0;
    for (let dy = -ry; dy <= ry; dy++) {
      for (let dx = -rx; dx <= rx; dx++) {
        let s = 0;
        let ss = 0;
        let m = 0;
        for (let i = 0; i < n; i += 5) {
          const px = x[i] + this.cx + dx;
          const py = y[i] + this.cy + dy;
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          const d = cur[at[i] + dy * w + dx] / light.gain - v[i];
          s += d;
          ss += d * d;
          m++;
        }
        if (m < n / 12) continue;
        const cost = (ss - (s * s) / m) / m;
        sum += cost;
        tried++;
        if (cost < best) {
          best = cost;
          bx = dx;
          by = dy;
        }
      }
    }
    return best < (0.5 * sum) / tried ? rotation(-Math.atan(by / this.f), Math.atan(bx / this.f), 0) : null;
  }
}

/** Follows the camera from picture to picture. Sizes and `f` (focal length) are in pixels of the pictures given to it. */
export class TurnTracker {
  constructor(w, h, f) {
    Object.assign(this, { w, h, f });
    this.fine = new Points(w, h, f, 2, 3);
    this.rough = new Points(Math.floor(w / 4), Math.floor(h / 4), f / 4, 1, 1);
    this.pool = [new Float32Array(w * h), new Float32Array(w * h)];
    this.R = NONE(); // reference -> last good picture
    this.speed = [0, 0, 0]; // radians per ms
    this.light = { gain: 1, offset: 0 };
    this.bad = 0;
    this.ref = null;
  }

  _reference(p) {
    this.ref = p;
    this.fine.reference(p.soft);
    this.rough.reference(p.small);
    this.R = NONE();
    this.light = { gain: 1, offset: 0 };
    this.tone = [1, 1, 1];
  }

  /**
   * @param {Uint8ClampedArray} rgba the next picture
   * @param {number} now its time in ms
   * @returns {{ok: boolean, guess: boolean, x: number, y: number, roll: number, tone: number[], ms: number}} since the last good
   *   picture: how far the content in the middle moved (pixels, right and down), how far it rotated (radians), and how much
   *   brighter red, green and blue became. `guess`: there was too little detail to see the sideways movement. ms: time since then
   */
  next(rgba, now) {
    const { w, h } = this;
    const gray = grayFromRGBA(rgba, w, h, 1).data;
    const p = { rgba, soft: soften(gray, w, h, this.pool.pop() || new Float32Array(w * h)) };
    p.small = downsample(p.soft, w, h, 4).data;
    const since = Math.max(5, now - this.time);
    const ms = Math.min(400, since); // nobody can foresee more than that
    if (!this.ref) {
      this._reference(p);
      this.time = now;
      return { ok: true, x: 0, y: 0, roll: 0, tone: [1, 1, 1], ms: 33 };
    }
    const expect = mul3(rotation(...this.speed.map((v) => v * ms)), this.R);
    let m = this._match(p, expect);
    // Much worse than the pictures before: lost, or caught at a place that only looks similar. Look everywhere.
    if (!m.ok || m.miss > 1 + 2.5 * this.fine.usual) {
      const found = this.rough.search(p.small, this.light);
      const other = found && this._match(p, found);
      if (other && other.ok && (!m.ok || other.miss < m.miss)) m = other;
    }
    if (!m.ok) {
      this.bad++;
      this.pool.push(p.soft);
      return { ok: false, x: 0, y: 0, roll: 0, tone: [1, 1, 1], ms: since };
    }
    const { R, light } = m;
    this.fine.learn(m.miss);
    this.rough.learn(m.rough);
    const turn = rotationOf(mul3(R, turned(this.R)));
    const keep = this.bad || ms > 200 ? 0 : 0.4;
    this.speed = turn.map((v, i) => this.speed[i] * keep + (v / since) * (1 - keep));
    this.bad = 0;
    this.time = now;
    const tone = this._tone(p.rgba, R, light);
    const out = { ok: true, guess: m.guess, x: turn[1] * this.f, y: -turn[0] * this.f, roll: turn[2], tone: tone.map((v, i) => v / this.tone[i]), ms: since };
    this.R = R;
    this.light = light;
    this.tone = tone;
    if (Math.abs(R[2]) * this.f > w * 0.1 || Math.abs(R[5]) * this.f > h * 0.07) {
      this.pool.push(this.ref.soft);
      this._reference(p);
    } else this.pool.push(p.soft);
    return out;
  }

  /** Match a picture with the reference, starting from an assumed turn. Two to four rounds are usual; after a jerk it takes more. */
  _match(p, from) {
    const R = from.slice();
    const light = { ...this.light };
    const rough = this.rough.fit(p.small, R, from, light, 14).miss;
    const r = this.fine.fit(p.soft, R, from, light, 12);
    return { ...r, rough, R, light, ok: r.seen > this.fine.n * 0.25 && r.miss < 2.5 + 0.42 * this.fine.spread };
  }

  /** Red, green and blue against the reference, from points that fit and are neither black nor burnt out. */
  _tone(rgba, R, light) {
    const { x, y, n, at, cx, cy } = this.fine;
    const { f, w, h } = this;
    const a = this.ref.rgba;
    const s = [1, 1, 1, 1, 1, 1];
    let m = 0;
    for (let i = 0; i < n; i += 7) {
      const z = f / (R[6] * x[i] + R[7] * y[i] + R[8] * f);
      const px = Math.round((R[0] * x[i] + R[1] * y[i] + R[2] * f) * z + cx);
      const py = Math.round((R[3] * x[i] + R[4] * y[i] + R[5] * f) * z + cy);
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const p = at[i] * 4;
      const q = (py * w + px) * 4;
      let use = Math.abs((rgba[q + 1] - light.offset) / light.gain - a[p + 1]) < 40;
      for (let c = 0; c < 3; c++) if (a[p + c] < 8 || a[p + c] > 244 || rgba[q + c] < 8 || rgba[q + c] > 244) use = false;
      if (!use) continue;
      m++;
      for (let c = 0; c < 3; c++) {
        s[c] += a[p + c];
        s[c + 3] += rgba[q + c];
      }
    }
    if (m < 40) return this.tone;
    return [s[3] / s[0], s[4] / s[1], s[5] / s[2]].map((v) => Math.min(3, Math.max(0.33, v)));
  }
}
