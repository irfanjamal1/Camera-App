// The older portrait effect: knows people only and runs on the page. Used where the portrait worker (src/subject)
// cannot: iOS 16 and older, or after it has failed.

import { makeCanvas, freeCanvas, clamp, pause, withTimeout } from './util.js';
import { boxBlurRGBA } from './frame.js';
import { personMask } from './live/masks.js';

export const segmentationSupported = () =>
  typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';

const SMALL = 256; // what the person model wants

/** How sure the person model is for each point of the picture (0..1). */
async function findPeople(canvas) {
  const c = makeCanvas(SMALL, SMALL);
  const x = c.getContext('2d', { willReadFrequently: true, alpha: false });
  x.imageSmoothingQuality = 'medium';
  x.drawImage(canvas, 0, 0, SMALL, SMALL);
  const { data } = x.getImageData(0, 0, SMALL, SMALL);
  freeCanvas(c);
  const { mask, w, h } = await withTimeout(personMask(data, SMALL, SMALL), 20000, 'Finding the person');
  return { mask: Float32Array.from(mask, (v) => v / 255), w, h };
}

// ---------------------------------------------------------------------------------------------
// Float helpers

/** Separable box filter (mean) with edge-aware normalisation. src and dst may not alias. */
function boxMean(src, w, h, r, dst, tmp) {
  // horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let cnt = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) {
      sum += src[row + x];
      cnt++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt;
      const add = x + r + 1;
      const sub = x - r;
      if (add < w) {
        sum += src[row + add];
        cnt++;
      }
      if (sub >= 0) {
        sum -= src[row + sub];
        cnt--;
      }
    }
  }
  // vertical
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) {
      sum += tmp[y * w + x];
      cnt++;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / cnt;
      const add = y + r + 1;
      const sub = y - r;
      if (add < h) {
        sum += tmp[add * w + x];
        cnt++;
      }
      if (sub >= 0) {
        sum -= tmp[sub * w + x];
        cnt--;
      }
    }
  }
}

/**
 * Guided filter (He et al.): smooths `p` while snapping its edges to edges in guide `I`.
 * Turns the coarse 256px model mask into an alpha matte that follows the real outline.
 */
export function guidedFilter(I, p, w, h, r, eps) {
  const n = w * h;
  const tmp = new Float32Array(n);
  const meanI = new Float32Array(n);
  const meanP = new Float32Array(n);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  const buf = new Float32Array(n);
  boxMean(I, w, h, r, meanI, tmp);
  boxMean(p, w, h, r, meanP, tmp);
  for (let i = 0; i < n; i++) buf[i] = I[i] * I[i];
  boxMean(buf, w, h, r, a, tmp); // a = corrI
  for (let i = 0; i < n; i++) buf[i] = I[i] * p[i];
  boxMean(buf, w, h, r, b, tmp); // b = corrIp
  for (let i = 0; i < n; i++) {
    const varI = a[i] - meanI[i] * meanI[i];
    const cov = b[i] - meanI[i] * meanP[i];
    const ai = cov / (varI + eps);
    a[i] = ai;
    b[i] = meanP[i] - ai * meanI[i];
  }
  boxMean(a, w, h, r, meanI, tmp); // meanI = mean_a
  boxMean(b, w, h, r, meanP, tmp); // meanP = mean_b
  const q = buf;
  for (let i = 0; i < n; i++) q[i] = clamp(meanI[i] * I[i] + meanP[i], 0, 1);
  return q;
}

function fitSize(w, h, long) {
  const s = Math.min(1, long / Math.max(w, h));
  return { w: Math.max(8, Math.round(w * s)), h: Math.max(8, Math.round(h * s)) };
}

/** Resample a single-channel float image (bilinear, via canvas). */
function resampleMask(mask, mw, mh, tw, th) {
  const src = makeCanvas(mw, mh);
  const sctx = src.getContext('2d');
  const id = sctx.createImageData(mw, mh);
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) {
    const v = mask[i] * 255;
    id.data[j] = id.data[j + 1] = id.data[j + 2] = v;
    id.data[j + 3] = 255;
  }
  sctx.putImageData(id, 0, 0);
  const dst = makeCanvas(tw, th);
  const dctx = dst.getContext('2d', { willReadFrequently: true });
  dctx.imageSmoothingEnabled = true;
  dctx.imageSmoothingQuality = 'high';
  dctx.drawImage(src, 0, 0, mw, mh, 0, 0, tw, th);
  const d = dctx.getImageData(0, 0, tw, th).data;
  const out = new Float32Array(tw * th);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = d[j] / 255;
  freeCanvas(src);
  freeCanvas(dst);
  return out;
}

/** Below this share of confidently-detected subject pixels there is nothing to keep sharp. */
export const MIN_SUBJECT = 0.03;

/** Fraction of the frame the model is confident belongs to the subject. */
export function subjectFraction(mask) {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] > 0.6) n++;
  return n / mask.length;
}

/** Blur radius (in pixels of a `long`-pixel image) for a 1..10 depth setting. */
const blurRadius = (long, strength) => Math.max(2, Math.round(long * (0.006 + 0.0028 * clamp(strength, 1, 10))));

/**
 * Portrait effect on a finished full-resolution canvas (in place): keeps the subject sharp and
 * blurs everything else.
 * @param {number[] | null} tap what the user chose, 0..1. This effect knows people only, so with anything else the photo
 *        is left untouched: the very thing that should stay sharp would be blurred.
 * @returns {Promise<{coverage: number, applied: boolean}>} coverage = fraction of the frame confidently
 *          detected as subject; when it is too small the photo is left untouched (applied = false)
 */
export async function portraitStill(canvas, strength, tap = null) {
  const W = canvas.width;
  const H = canvas.height;

  // 1. Coarse subject mask from the model.
  const { mask: coarse, w: mw, h: mh } = await findPeople(canvas);
  const coverage = subjectFraction(coarse);
  if (coverage < MIN_SUBJECT) return { coverage, applied: false }; // nobody in frame: leave the photo as it is
  const cell = (v, n) => Math.min(n - 1, Math.floor(v * n));
  if (tap && !(coarse[cell(tap[1], mh) * mw + cell(tap[0], mw)] > 0.5)) return { coverage, applied: false };
  await pause();

  // 2. Refine against the photo at a working resolution.
  const g = fitSize(W, H, 720);
  const gc = makeCanvas(g.w, g.h);
  const gctx = gc.getContext('2d', { willReadFrequently: true, alpha: false });
  gctx.imageSmoothingQuality = 'high';
  gctx.drawImage(canvas, 0, 0, W, H, 0, 0, g.w, g.h);
  const gd = gctx.getImageData(0, 0, g.w, g.h).data;
  const I = new Float32Array(g.w * g.h);
  for (let i = 0, j = 0; i < I.length; i++, j += 4) I[i] = (0.299 * gd[j] + 0.587 * gd[j + 1] + 0.114 * gd[j + 2]) / 255;
  const p = resampleMask(coarse, mw, mh, g.w, g.h);
  const q = guidedFilter(I, p, g.w, g.h, Math.max(4, Math.round(g.w / 60)), 0.0015);
  // Tighten the matte so soft model edges do not leave a see-through fringe.
  for (let i = 0; i < q.length; i++) q[i] = clamp((q[i] - 0.2) / 0.6, 0, 1);
  await pause();

  // 3. Alpha matte as a canvas.
  const mc = makeCanvas(g.w, g.h);
  const mctx = mc.getContext('2d');
  const mid = mctx.createImageData(g.w, g.h);
  for (let i = 0, j = 0; i < q.length; i++, j += 4) {
    mid.data[j] = mid.data[j + 1] = mid.data[j + 2] = 255;
    mid.data[j + 3] = q[i] * 255;
  }
  mctx.putImageData(mid, 0, 0);

  // 4. Background blur at low resolution, ignoring subject pixels so they do not bleed into it.
  const b = fitSize(W, H, 360);
  const bc = makeCanvas(b.w, b.h);
  const bctx = bc.getContext('2d', { willReadFrequently: true, alpha: false });
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(canvas, 0, 0, W, H, 0, 0, b.w, b.h);
  const bimg = bctx.getImageData(0, 0, b.w, b.h);
  const bd = bimg.data;
  const qs = resampleMask(q, g.w, g.h, b.w, b.h);
  const n = b.w * b.h;
  const wgt = new Float32Array(n);
  const r = new Float32Array(n);
  const gg = new Float32Array(n);
  const bb = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const wv = 1 - clamp(qs[i] * 1.6, 0, 1); // 0 on (and just around) the subject
    wgt[i] = wv;
    r[i] = bd[j] * wv;
    gg[i] = bd[j + 1] * wv;
    bb[i] = bd[j + 2] * wv;
  }
  const rad = blurRadius(Math.max(b.w, b.h), strength);
  const tmp = new Float32Array(n);
  const s1 = new Float32Array(n);
  const blur3 = (arr) => {
    boxMean(arr, b.w, b.h, rad, s1, tmp);
    boxMean(s1, b.w, b.h, rad, arr, tmp);
    boxMean(arr, b.w, b.h, rad, s1, tmp);
    arr.set(s1);
  };
  blur3(wgt);
  blur3(r);
  blur3(gg);
  blur3(bb);
  // Plain blur as a fallback where almost no background contributes (deep inside the subject).
  const plain = new Uint8ClampedArray(bd);
  boxBlurRGBA(plain, b.w, b.h, rad, 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const wv = wgt[i];
    if (wv > 0.02) {
      bd[j] = r[i] / wv;
      bd[j + 1] = gg[i] / wv;
      bd[j + 2] = bb[i] / wv;
    } else {
      bd[j] = plain[j];
      bd[j + 1] = plain[j + 1];
      bd[j + 2] = plain[j + 2];
    }
  }
  bctx.putImageData(bimg, 0, 0);
  await pause();

  // 5. Composite at full resolution: blurred background, sharp subject on top.
  const fg = makeCanvas(W, H);
  const fctx = fg.getContext('2d');
  fctx.imageSmoothingEnabled = true;
  fctx.imageSmoothingQuality = 'high';
  fctx.drawImage(mc, 0, 0, g.w, g.h, 0, 0, W, H);
  fctx.globalCompositeOperation = 'source-in';
  fctx.drawImage(canvas, 0, 0);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bc, 0, 0, b.w, b.h, 0, 0, W, H);
  ctx.drawImage(fg, 0, 0);

  freeCanvas(fg);
  freeCanvas(gc);
  freeCanvas(mc);
  freeCanvas(bc);
  return { coverage, applied: true };
}
