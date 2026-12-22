// Frame grabbing, cropping, colour filters, thumbnails and blur helpers.
// Everything here works on what the preview shows, so saved output matches the viewfinder.

import { makeCanvas, freeCanvas, canvasToBlob, clamp, pause } from './util.js';

/** width / height for an aspect choice, given whether the frame is held portrait. */
export function aspectValue(aspect, portrait) {
  const base = aspect === '16:9' ? 16 / 9 : aspect === '1:1' ? 1 : 4 / 3;
  return portrait ? 1 / base : base;
}

/** Largest centred rectangle of aspect `ar` inside vw x vh, shrunk by a software zoom factor. */
export function cropRect(vw, vh, ar, zoom = 1) {
  let w = vw;
  let h = vw / ar;
  if (h > vh) {
    h = vh;
    w = vh * ar;
  }
  w /= zoom;
  h /= zoom;
  return { sx: (vw - w) / 2, sy: (vh - h) / 2, sw: w, sh: h };
}

/** The same rectangle in whole camera pixels, for the photo engine. */
export function cropPixels(vw, vh, ar, zoom = 1) {
  const r = cropRect(vw, vh, ar, zoom);
  const w = Math.min(vw, Math.max(2, Math.round(r.sw)));
  const h = Math.min(vh, Math.max(2, Math.round(r.sh)));
  return { x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2), w, h };
}

// iOS caps a canvas at 16,777,216 pixels; stay under it with some margin.
export const MAX_CANVAS_PIXELS = 16000000;

/**
 * Draw the current video frame to a new canvas.
 * @param {CanvasImageSource} source video (or image/canvas)
 * @param {number} vw source width  @param {number} vh source height
 * @param {{ar?: number, zoom?: number, mirror?: boolean, maxPixels?: number, maxDim?: number, readback?: boolean}} o
 *        readback: the pixels will be read back (filters, stacking), so keep the canvas in main memory
 */
export function grab(source, vw, vh, o = {}) {
  const ar = o.ar || vw / vh;
  const r = cropRect(vw, vh, ar, o.zoom || 1);
  let outW = Math.round(r.sw);
  let outH = Math.round(r.sh);
  const maxPixels = o.maxPixels || MAX_CANVAS_PIXELS;
  let scale = 1;
  if (outW * outH > maxPixels) scale = Math.sqrt(maxPixels / (outW * outH));
  if (o.maxDim && Math.max(outW, outH) * scale > o.maxDim) scale = o.maxDim / Math.max(outW, outH);
  outW = Math.max(2, Math.round(outW * scale));
  outH = Math.max(2, Math.round(outH * scale));
  const canvas = makeCanvas(outW, outH);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: !!o.readback });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (o.mirror) {
    ctx.translate(outW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, 0, 0, outW, outH);
  if (o.mirror) ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

// ---------------------------------------------------------------------------------------------
// Colour filters. Each is a list of CSS filter functions, so the live preview (CSS on the <video>)
// and the saved photo (the same maths applied to pixels) match.

export const FILTERS = {
  none: { label: 'Original', ops: [] },
  vivid: { label: 'Vivid', ops: [['saturate', 1.4], ['contrast', 1.1]] },
  warm: { label: 'Warm', ops: [['sepia', 0.25], ['saturate', 1.3], ['brightness', 1.03]] },
  dramatic: { label: 'Dramatic', ops: [['contrast', 1.3], ['saturate', 0.85]] },
  fade: { label: 'Fade', ops: [['contrast', 0.85], ['brightness', 1.08], ['saturate', 0.8]] },
  mono: { label: 'Mono', ops: [['grayscale', 1], ['contrast', 1.1]] },
  noir: { label: 'Noir', ops: [['grayscale', 1], ['contrast', 1.4], ['brightness', 0.92]] },
  sepia: { label: 'Sepia', ops: [['sepia', 0.8]] },
};

export const evFactor = (ev) => Math.pow(2, ev * 0.6);

function opsFor(filter, ev) {
  const ops = (FILTERS[filter] || FILTERS.none).ops.slice();
  if (ev) ops.push(['brightness', evFactor(ev)]);
  return ops;
}

export function cssFilter(filter, ev = 0) {
  const ops = opsFor(filter, ev);
  return ops.length ? ops.map(([f, v]) => `${f}(${Number(v.toFixed(4))})`).join(' ') : 'none';
}

function opMatrix(name, v) {
  // 3x4: rows R,G,B; columns R,G,B,offset (0..255 space). Definitions follow the CSS Filter Effects spec.
  switch (name) {
    case 'brightness':
      return [v, 0, 0, 0, 0, v, 0, 0, 0, 0, v, 0];
    case 'contrast': {
      const o = 127.5 * (1 - v);
      return [v, 0, 0, o, 0, v, 0, o, 0, 0, v, o];
    }
    case 'saturate':
      return [
        0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v, 0,
        0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v, 0,
        0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v, 0,
      ];
    case 'grayscale': {
      const k = 1 - clamp(v, 0, 1);
      return [
        0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k, 0,
        0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k, 0,
        0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k, 0,
      ];
    }
    case 'sepia': {
      const k = 1 - clamp(v, 0, 1);
      return [
        0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0,
        0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0,
        0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0,
      ];
    }
    default:
      return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  }
}

/** b after a (both 3x4). */
function mul(b, a) {
  const out = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        b[r * 4] * a[c] + b[r * 4 + 1] * a[4 + c] + b[r * 4 + 2] * a[8 + c] + (c === 3 ? b[r * 4 + 3] : 0);
    }
  }
  return out;
}

export function filterMatrix(filter, ev = 0) {
  let m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  for (const [name, v] of opsFor(filter, ev)) m = mul(opMatrix(name, v), m);
  return m;
}

export const isIdentity = (m) =>
  m.every((v, i) => Math.abs(v - (i === 0 || i === 5 || i === 10 ? 1 : 0)) < 1e-6);

/**
 * Apply a 3x4 colour matrix to a canvas in place. Processed in strips to keep memory low, and it
 * yields between strips so the app stays responsive while a 12 MP photo is being developed.
 */
export async function applyMatrix(canvas, m) {
  if (isIdentity(m)) return;
  const ctx = canvas.getContext('2d', { alpha: false });
  const W = canvas.width;
  const H = canvas.height;
  const strip = Math.max(16, Math.floor(2000000 / W));
  const [a0, a1, a2, a3, b0, b1, b2, b3, c0, c1, c2, c3] = m;
  for (let y = 0; y < H; y += strip) {
    const h = Math.min(strip, H - y);
    const img = ctx.getImageData(0, y, W, h);
    const d = img.data;
    for (let i = 0, n = d.length; i < n; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      d[i] = a0 * r + a1 * g + a2 * b + a3;
      d[i + 1] = b0 * r + b1 * g + b2 * b + b3;
      d[i + 2] = c0 * r + c1 * g + c2 * b + c3;
    }
    ctx.putImageData(img, 0, y);
    if (y + strip < H && !document.hidden) await pause(); // in the background a timer takes a whole second
  }
}

// ---------------------------------------------------------------------------------------------

export async function makeThumb(source, sw, sh, max = 360) {
  const s = Math.min(1, max / Math.max(sw, sh));
  const c = makeCanvas(Math.max(2, sw * s), Math.max(2, sh * s));
  const ctx = c.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, sw, sh, 0, 0, c.width, c.height);
  const blob = await canvasToBlob(c, 'image/jpeg', 0.75);
  freeCanvas(c);
  return blob;
}

let lumaCanvas = null;
/** Mean brightness (0..255) of what the camera currently sees. */
export function meanLuma(video) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return 128;
  if (!lumaCanvas) lumaCanvas = makeCanvas(24, 24);
  const ctx = lumaCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, vw, vh, 0, 0, 24, 24);
  const d = ctx.getImageData(0, 0, 24, 24).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  return sum / (d.length / 4);
}

/** Small grayscale copy of the centre square of a source, as Float32Array (n x n). */
export function graySquare(source, sw, sh, n = 32) {
  const side = Math.min(sw, sh);
  const c = makeCanvas(n, n);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  const out = new Float32Array(n * n);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) out[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  freeCanvas(c);
  return out;
}

/**
 * In-place box blur on RGBA bytes (alpha untouched). Three passes approximate a Gaussian.
 * Used on small, downscaled images only.
 */
export function boxBlurRGBA(data, w, h, radius, passes = 3) {
  radius = Math.max(1, Math.round(radius));
  const tmp = new Uint8ClampedArray(data.length);
  const win = radius * 2 + 1;
  for (let p = 0; p < passes; p++) {
    // horizontal: data -> tmp
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += data[row + clamp(k, 0, w - 1) * 4 + ch];
        for (let x = 0; x < w; x++) {
          tmp[row + x * 4 + ch] = sum / win;
          const add = Math.min(w - 1, x + radius + 1);
          const sub = Math.max(0, x - radius);
          sum += data[row + add * 4 + ch] - data[row + sub * 4 + ch];
        }
      }
    }
    // vertical: tmp -> data
    for (let x = 0; x < w; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += tmp[clamp(k, 0, h - 1) * w * 4 + x * 4 + ch];
        for (let y = 0; y < h; y++) {
          data[y * w * 4 + x * 4 + ch] = sum / win;
          const add = Math.min(h - 1, y + radius + 1);
          const sub = Math.max(0, y - radius);
          sum += tmp[add * w * 4 + x * 4 + ch] - tmp[sub * w * 4 + x * 4 + ch];
        }
      }
    }
  }
}
