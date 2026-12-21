// Night mode: several frames are captured, aligned and averaged, which removes most sensor noise
// (noise falls with the square root of the frame count), then the result is brightened.
// Where iOS allows it, the camera is first slowed to a few frames per second so each frame gets a
// longer exposure.

import { grab } from './frame.js';
import { estimateShift, grayFromRGBA } from './motion.js';
import { nextFrame, sleep, clamp, freeCanvas, makeCanvas, log } from './util.js';

const MAX_PIXELS = 5.0e6; // working resolution cap (keeps memory use modest on a phone)

function noiseThreshold(ref, cur, W, H, dx, dy) {
  // Robust spread of the difference between two aligned frames, sampled on a sparse grid.
  const diffs = [];
  const stepX = Math.max(7, Math.floor(W / 90));
  const stepY = Math.max(7, Math.floor(H / 70));
  for (let y = Math.max(0, -dy) + 4; y < Math.min(H, H - dy) - 4; y += stepY) {
    for (let x = Math.max(0, -dx) + 4; x < Math.min(W, W - dx) - 4; x += stepX) {
      const a = ref[(y * W + x) * 4 + 1];
      const b = cur[((y + dy) * W + x + dx) * 4 + 1];
      diffs.push(Math.abs(a - b));
    }
  }
  if (!diffs.length) return 30;
  diffs.sort((a, b) => a - b);
  const sigma = 1.4826 * diffs[diffs.length >> 1];
  return clamp(Math.round(3.5 * sigma + 8), 14, 90);
}

function accumulate(acc, cnt, ref, cur, W, H, dx, dy, T) {
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(H, H - dy);
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(W, W - dx);
  for (let y = y0; y < y1; y++) {
    let i = (y * W + x0) * 4;
    let j = ((y + dy) * W + x0 + dx) * 4;
    let p = (y * W + x0) * 3;
    let c = y * W + x0;
    for (let x = x0; x < x1; x++, i += 4, j += 4, p += 3, c++) {
      let d = cur[j + 1] - ref[i + 1];
      if (d < 0) d = -d;
      // Pixels that differ a lot from the first frame are moving subjects: leave them out (no ghosts).
      if (d <= T) {
        acc[p] += cur[j];
        acc[p + 1] += cur[j + 1];
        acc[p + 2] += cur[j + 2];
        cnt[c]++;
      }
    }
  }
}

function finish(acc, cnt, W, H) {
  const n = W * H;
  // Brightness statistics of the averaged image.
  const hist = new Uint32Array(256);
  let total = 0;
  let sum = 0;
  for (let c = 0; c < n; c += 13) {
    const p = c * 3;
    const k = cnt[c];
    const l = Math.min(255, Math.round((0.299 * acc[p] + 0.587 * acc[p + 1] + 0.114 * acc[p + 2]) / k));
    hist[l]++;
    total++;
    sum += l;
  }
  let run = 0;
  let p99 = 255;
  for (let i = 0; i < 256; i++) {
    run += hist[i];
    if (run >= total * 0.99) {
      p99 = i;
      break;
    }
  }
  const mean = sum / Math.max(1, total);
  const gain = clamp(215 / Math.max(p99, 8), 1, 3.2);
  const lifted = Math.min(255, mean * gain);
  const gamma = lifted < 80 ? clamp(Math.log(95 / 255) / Math.log(Math.max(lifted, 4) / 255), 0.62, 1) : 1;
  const lut = new Uint8ClampedArray(4096);
  for (let i = 0; i < 4096; i++) {
    const x = Math.min(1, ((i / 16) * gain) / 255);
    lut[i] = Math.round(255 * Math.pow(x, gamma));
  }
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });
  const strip = Math.max(16, Math.floor(1500000 / W));
  for (let y = 0; y < H; y += strip) {
    const h = Math.min(strip, H - y);
    const img = ctx.createImageData(W, h);
    const d = img.data;
    let c = y * W;
    let p = c * 3;
    for (let i = 0, m = W * h * 4; i < m; i += 4, c++, p += 3) {
      const k = 16 / cnt[c];
      d[i] = lut[Math.min(4095, (acc[p] * k) | 0)];
      d[i + 1] = lut[Math.min(4095, (acc[p + 1] * k) | 0)];
      d[i + 2] = lut[Math.min(4095, (acc[p + 2] * k) | 0)];
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, y);
  }
  log('night finish', { gain: +gain.toFixed(2), gamma: +gamma.toFixed(2), mean: Math.round(mean), p99 });
  return canvas;
}

/**
 * @param {{video: HTMLVideoElement, camera: object, ar: number, zoom: number, mirror: boolean,
 *          count?: number, restoreFps?: number, onProgress?: (done: number, total: number) => void,
 *          cancelled?: () => boolean}} o
 * @returns {Promise<{canvas: HTMLCanvasElement, used: number}>}
 */
export async function captureNight(o) {
  const { video, camera } = o;
  const count = o.count || 10;
  const slow = await camera.setFrameRate(5);
  if (slow) await sleep(900); // let auto-exposure settle on the longer shutter
  let acc = null;
  let cnt = null;
  let ref = null;
  let refGray = null;
  let W = 0;
  let H = 0;
  let T = 30;
  let used = 0;
  try {
    for (let k = 0; k < count; k++) {
      if (o.cancelled && o.cancelled()) break;
      await nextFrame(video, slow ? 700 : 250);
      if (!slow && k) await sleep(110); // spread the samples in time
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) continue;
      const c = grab(video, vw, vh, { ar: o.ar, zoom: o.zoom, mirror: o.mirror, maxPixels: MAX_PIXELS, readback: true });
      if (k > 0 && used > 0 && (c.width !== W || c.height !== H)) {
        freeCanvas(c); // phone rotated mid-capture: ignore this frame
        continue;
      }
      const cur = c.getContext('2d', { alpha: false }).getImageData(0, 0, c.width, c.height).data;
      if (used === 0) {
        W = c.width;
        H = c.height;
        ref = cur;
        refGray = grayFromRGBA(cur, W, H, 4);
        acc = new Uint16Array(W * H * 3);
        cnt = new Uint8Array(W * H).fill(1);
        for (let i = 0, p = 0; p < acc.length; i += 4, p += 3) {
          acc[p] = cur[i];
          acc[p + 1] = cur[i + 1];
          acc[p + 2] = cur[i + 2];
        }
      } else {
        const g = grayFromRGBA(cur, W, H, 4);
        const est = estimateShift(refGray.data, g.data, g.w, g.h, {
          rx: Math.round(g.w * 0.05),
          ry: Math.round(g.h * 0.05),
          coarse: 4,
        });
        // Use the measured shift only when it really is better than no shift at all.
        const good = est.score <= est.flat;
        const dx = good ? Math.round(est.dx * 4) : 0;
        const dy = good ? Math.round(est.dy * 4) : 0;
        if (used === 1) T = noiseThreshold(ref, cur, W, H, dx, dy);
        accumulate(acc, cnt, ref, cur, W, H, dx, dy, T);
      }
      freeCanvas(c);
      used++;
      o.onProgress && o.onProgress(k + 1, count);
      await sleep(0); // keep the UI responsive
    }
  } finally {
    if (slow) await camera.setFrameRate(o.restoreFps || 30);
  }
  if (!used) throw new Error('Camera not ready');
  log('night stack', { frames: used, W, H, T, slow });
  return { canvas: finish(acc, cnt, W, H), used };
}
