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
