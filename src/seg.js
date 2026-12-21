// On-device subject segmentation and background blur (Portrait photos, Cinematic video).
//
// The model (MediaPipe Selfie Segmentation, Apache-2.0) runs in WebAssembly on the phone's CPU via a
// TensorFlow Lite build. Frames never leave the device: the runtime and the model are served from
// this site and the page's Content-Security-Policy forbids any other network destination.

import { makeCanvas, freeCanvas, clamp, log, pause } from './util.js';
import { boxBlurRGBA } from './frame.js';
import checksums from './checksums.js';

// Minimal module using a SIMD opcode; validates only where WebAssembly SIMD exists.
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

function simdSupported() {
  try {
    return typeof WebAssembly === 'object' && WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

export const segmentationSupported = () =>
  typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';

const asset = (path) => new URL(path, document.baseURI).href;

// SHA-256 of each downloadable component, fixed when the app was built (see build.mjs).
const EXPECTED = checksums;

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** Download one of the app's own binary components and verify it before it is used. */
async function fetchBytes(path) {
  const res = await fetch(asset(path), { credentials: 'omit', redirect: 'error' });
  if (!res.ok) throw new Error('Could not load ' + path + ' (' + res.status + ')');
  const buffer = await res.arrayBuffer();
  const want = EXPECTED[path];
  if (!want) throw new Error('No checksum is known for ' + path);
  if (!(typeof crypto === 'object' && crypto.subtle)) throw new Error('This browser cannot verify downloads (HTTPS is required)');
  if ((await sha256Hex(buffer)) !== want) throw new Error('A downloaded component did not match its checksum: ' + path);
  return buffer;
}

let loading = null;
/** Load the model once; resolves to a Segmenter. */
export function loadSegmenter() {
  if (!loading) {
    loading = Segmenter.create().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

class Segmenter {
  static async create() {
    const simd = simdSupported();
    const [wasmBinary, model, glue] = await Promise.all([
      fetchBytes(simd ? 'vendor/tflite/tflite-simd.wasm' : 'vendor/tflite/tflite.wasm'),
      fetchBytes('vendor/models/selfie_segmentation.tflite'),
      simd ? import('./vendor/tflite-simd.js') : import('./vendor/tflite.js'),
    ]);
    const tfl = await glue.default({ wasmBinary, print: () => {}, printErr: () => {} });
    tfl.HEAPU8.set(new Uint8Array(model), tfl._getModelBufferMemoryOffset());
    const rc = tfl._loadModel(model.byteLength);
    if (rc !== 0) throw new Error('Segmentation model failed to load (' + rc + ')');
    const s = new Segmenter();
    s.tfl = tfl;
    s.simd = simd;
    s.iw = tfl._getInputWidth();
    s.ih = tfl._getInputHeight();
    s.ow = tfl._getOutputWidth();
    s.oh = tfl._getOutputHeight();
    s.oc = tfl._getOutputChannelCount();
    if (tfl._getInputChannelCount() !== 3 || s.iw < 16 || s.ow < 16) throw new Error('Unexpected model shape');
    s.inOff = tfl._getInputMemoryOffset() >> 2;
    s.outOff = tfl._getOutputMemoryOffset() >> 2;
    s.canvas = makeCanvas(s.iw, s.ih);
    s.ctx = s.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    s.ctx.imageSmoothingQuality = 'medium';
    s.out = new Float32Array(s.ow * s.oh);
    log('segmenter ready', { simd, input: s.iw + 'x' + s.ih, output: s.ow + 'x' + s.oh + 'x' + s.oc });
    return s;
  }

  /**
   * Segment a region of a source. Returns a Float32Array (ow*oh) of subject probability 0..1.
   * The returned array is reused by the next call.
   */
  run(source, sx, sy, sw, sh) {
    const { ctx, iw, ih, tfl } = this;
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, iw, ih);
    const d = ctx.getImageData(0, 0, iw, ih).data;
    let heap = tfl.HEAPF32;
    const k = 1 / 255;
    for (let i = 0, j = this.inOff, n = d.length; i < n; i += 4, j += 3) {
      heap[j] = d[i] * k;
      heap[j + 1] = d[i + 1] * k;
      heap[j + 2] = d[i + 2] * k;
    }
    tfl._runInference();
    heap = tfl.HEAPF32; // the heap view can be replaced if wasm memory grew
    const out = this.out;
    const o = this.outOff;
    if (this.oc === 1) {
      for (let i = 0, n = out.length; i < n; i++) out[i] = heap[o + i];
    } else {
      // Two-class logits (background, subject): softmax.
      for (let i = 0, n = out.length; i < n; i++) {
        const a = heap[o + i * 2];
        const b = heap[o + i * 2 + 1];
        const m = Math.max(a, b);
        const ea = Math.exp(a - m);
        const eb = Math.exp(b - m);
        out[i] = eb / (ea + eb);
      }
    }
    return out;
  }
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
 * @returns {Promise<{coverage: number, applied: boolean}>} coverage = fraction of the frame confidently
 *          detected as subject; when it is too small the photo is left untouched (applied = false)
 */
export async function portraitStill(canvas, strength) {
  const seg = await loadSegmenter();
  const W = canvas.width;
  const H = canvas.height;

  // 1. Coarse subject mask from the model. Copied, because the live preview shares the model's
  //    output buffer and gets to run whenever this function yields.
  const coarse = Float32Array.from(seg.run(canvas, 0, 0, W, H));
  const coverage = subjectFraction(coarse);
  if (coverage < MIN_SUBJECT) return { coverage, applied: false }; // nobody in frame: leave the photo as it is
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
  const p = resampleMask(coarse, seg.ow, seg.oh, g.w, g.h);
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

/**
 * Live subject-sharp / background-blurred rendering of the camera feed into a canvas.
 * Drives the Portrait preview and is what Cinematic mode records.
 */
export class LiveBlur {
  constructor(seg) {
    this.seg = seg;
    this.mask = makeCanvas(seg.ow, seg.oh);
    this.mctx = this.mask.getContext('2d');
    this.mimg = this.mctx.createImageData(seg.ow, seg.oh);
    this.ema = null;
    this.base = makeCanvas(2, 2);
    this.s1 = makeCanvas(2, 2);
    this.s2 = makeCanvas(2, 2);
    this.s3 = makeCanvas(2, 2);
    this.frame = 0;
    this.coverage = 0;
    this.active = false; // a subject is in view, so the blur is being applied
  }

  reset() {
    this.ema = null;
    this.frame = 0;
  }

  _updateMask(video, crop) {
    const m = this.seg.run(video, crop.sx, crop.sy, crop.sw, crop.sh);
    const n = m.length;
    if (!this.ema) {
      this.ema = new Float32Array(n);
      this.ema.set(m);
    }
    const ema = this.ema;
    const d = this.mimg.data;
    let strong = 0;
    for (let i = 0, j = 3; i < n; i++, j += 4) {
      const e = (ema[i] = ema[i] * 0.4 + m[i] * 0.6); // temporal smoothing: steadier edges
      if (e > 0.6) strong++;
      d[j] = clamp((e - 0.3) * 2.5, 0, 1) * 255;
    }
    this.coverage = strong / n;
    // Hysteresis so the effect does not flicker when a subject is at the edge of detection.
    if (this.active) this.active = this.coverage >= MIN_SUBJECT * 0.6;
    else this.active = this.coverage >= MIN_SUBJECT;
    this.mctx.putImageData(this.mimg, 0, 0);
  }

  /**
   * @param {CanvasRenderingContext2D} ctx destination (canvas must have an alpha channel)
   * @param {{sx:number, sy:number, sw:number, sh:number}} crop region of the video to show
   * @param {{mirror?: boolean, strength?: number, segEvery?: number}} o
   */
  render(ctx, W, H, video, crop, o = {}) {
    const size = (c, w, h, alpha) => {
      w = Math.max(2, Math.round(w));
      h = Math.max(2, Math.round(h));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const x = c.getContext('2d', { alpha: !!alpha });
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'medium';
      return x;
    };

    // Scale the (possibly 12 MP) camera frame down once; everything else works from this copy.
    const xb = size(this.base, W, H);
    xb.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, W, H);

    const segEvery = o.segEvery || 1;
    if (this.frame % segEvery === 0 || !this.ema) this._updateMask(this.base, { sx: 0, sy: 0, sw: W, sh: H });
    this.frame++;

    if (!this.active) {
      // Nobody in view: show the plain picture rather than blurring everything.
      ctx.save();
      if (o.mirror) {
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(this.base, 0, 0);
      ctx.restore();
      return;
    }

    // Cheap, smooth blur: shrink in stages, then enlarge in stages.
    const long = Math.max(W, H);
    const div = 8 + clamp(o.strength ?? 6, 1, 10) * 2.6;
    const k1 = Math.max(1, long / 320);
    const x1 = size(this.s1, W / k1, H / k1);
    x1.drawImage(this.base, 0, 0, W, H, 0, 0, this.s1.width, this.s1.height);
    const x2 = size(this.s2, W / div, H / div);
    x2.drawImage(this.s1, 0, 0, this.s1.width, this.s1.height, 0, 0, this.s2.width, this.s2.height);
    const x3 = size(this.s3, this.s2.width * 4, this.s2.height * 4);
    x3.drawImage(this.s2, 0, 0, this.s2.width, this.s2.height, 0, 0, this.s3.width, this.s3.height);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    if (o.mirror) {
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
    }
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(this.mask, 0, 0, this.mask.width, this.mask.height, 0, 0, W, H);
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(this.base, 0, 0);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(this.s3, 0, 0, this.s3.width, this.s3.height, 0, 0, W, H);
    ctx.restore();
  }

  dispose() {
    freeCanvas(this.mask);
    freeCanvas(this.base);
    freeCanvas(this.s1);
    freeCanvas(this.s2);
    freeCanvas(this.s3);
    this.ema = null;
  }
}
