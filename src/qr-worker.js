// The part of qr.js that costs time, in a worker: shrinks a camera frame, measures its brightness, reads QR codes.

import jsQR from 'jsqr';

// Long side of the picture that is searched. 480 (as before) loses small and tilted codes; 1280 takes many times
// longer and fails in the dark, because nothing averages the noise away.
const LONG = 640;
const LONG_LIGHT = 80; // when only the brightness is wanted

/** Are five stripes 1:1:3:1:1 wide, as across a corner mark of a code? Returns the width of 1, or 0. */
function stripes(r) {
  const m = (r[0] + r[1] + r[2] + r[3] + r[4]) / 7;
  const off = m * 0.3 + 0.5;
  return m >= 2 && r.every((v, i) => (i === 2 ? Math.abs(v - 3 * m) < 2 * off : Math.abs(v - m) < off)) ? m : 0;
}

/**
 * Are there three things like the corner marks of a code, dark on light or the other way round? Only a hint to look again
 * soon and to try light codes on dark; what is read never depends on it. (Of 102 made-up scenes with a code 85 give the
 * hint, of 16 photos and pages of text none.)
 */
export function likeCode(d, w, h) {
  const SEG = 32;
  const n = Math.floor(w / SEG);
  const lo = new Uint8Array(n);
  const hi = new Uint8Array(n);
  const mid = new Uint8Array(n);
  const run = [0, 0, 0, 0, 0];
  const marks = [];
  for (let y = 1; y < h; y += 2) {
    const row = y * w;
    for (let s = 0; s < n; s++) {
      let a = 255;
      let b = 0;
      for (let i = row + s * SEG, e = i + SEG; i < e; i++) {
        if (d[i] < a) a = d[i];
        if (d[i] > b) b = d[i];
      }
      lo[s] = a;
      hi[s] = b;
    }
    // Halfway between the darkest and the brightest nearby: follows shadows across the picture.
    for (let s = 0; s < n; s++) {
      const l = Math.max(0, s - 1);
      const r = Math.min(n - 1, s + 1);
      mid[s] = (Math.min(lo[l], lo[s], lo[r]) + Math.max(hi[l], hi[s], hi[r])) >> 1;
    }
    run.fill(0);
    let ink = false;
    for (let x = 0, e = n * SEG; x < e; x++) {
      if (d[row + x] < mid[x >> 5] === ink) {
        run[4]++;
        continue;
      }
      const m = stripes(run);
      if (m) {
        // The same stripes have to be there from top to bottom.
        const c = Math.round(x - run[4] - run[3] - run[2] / 2);
        const t = mid[c >> 5];
        const half = (step) => {
          const k = [0, 0, 0];
          let Y = y;
          for (let i = 0, on = ink; i < 3; i++, on = !on) for (; Y >= 0 && Y < h && k[i] <= 4 * m && d[Y * w + c] < t === on; Y += step) k[i]++;
          return k;
        };
        const [c1, b1, a1] = half(-1);
        const [c2, b2, a2] = half(1);
        const M = stripes([a1, b1, c1 + c2 - 1, b2, a2]);
        if (M && M < 1.7 * m && m < 1.7 * M && !marks.some((f) => Math.hypot(f.x - c, f.y - y) < 5 * m)) {
          if (marks.filter((f) => f.m < 1.7 * m && m < 1.7 * f.m && Math.hypot(f.x - c, f.y - y) < 65 * m).length >= 2) return true;
          marks.push({ x: c, y, m });
        }
      }
      run.copyWithin(0, 1);
      run[4] = 1;
      ink = !ink;
    }
  }
  return false;
}

let looks = 0;

/**
 * Looks at a picture (RGBA).
 * @returns {{luma: number, text: string | null, near: boolean}} luma: mean brightness, 0 to 255; near: something looks like a code
 */
export function look(rgba, w, h, codes = true) {
  const grey = new Uint8Array(w * h);
  let sum = 0;
  for (let i = 0, j = 0; i < grey.length; i++, j += 4) sum += grey[i] = (rgba[j] * 54 + rgba[j + 1] * 183 + rgba[j + 2] * 19) >> 8;
  const luma = sum / grey.length;
  if (!codes) return { luma, text: null, near: false };
  const near = likeCode(grey, w, h);
  // Light codes on dark are rare and double the work: tried when something looks like a code, else every third time.
  const both = near || looks++ % 3 === 2;
  const r = jsQR(rgba, w, h, { inversionAttempts: both ? 'attemptBoth' : 'dontInvert' });
  return { luma, text: r && r.data ? r.data.slice(0, 2048) : null, near };
}

let canvas = null;

/** The pixels of a message: a camera frame that still has to be shrunk, or what the page has shrunk already. */
function pixelsOf({ frame, buffer, w, h, codes }) {
  if (buffer) return [new Uint8ClampedArray(buffer), w, h];
  try {
    // Frames come as the sensor delivers them, on a phone held upright lying on their side: no matter for codes.
    const s = Math.min(1, (codes ? LONG : LONG_LIGHT) / Math.max(frame.displayWidth, frame.displayHeight));
    w = Math.max(32, Math.round(frame.displayWidth * s));
    h = Math.max(32, Math.round(frame.displayHeight * s));
    if (!canvas) canvas = new OffscreenCanvas(w, h);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    ctx.drawImage(frame, 0, 0, w, h);
    return [ctx.getImageData(0, 0, w, h).data, w, h];
  } finally {
    frame.close(); // the camera has only a few of these buffers
  }
}

globalThis.onmessage = ({ data }) => {
  if (data.hello) {
    let ok = false;
    try {
      ok = !!new OffscreenCanvas(1, 1).getContext('2d');
    } catch {
      /* iOS 16.3 and older: the page shrinks the picture itself */
    }
    globalThis.postMessage({ canvas: ok });
    return;
  }
  const t0 = performance.now();
  try {
    const [rgba, w, h] = pixelsOf(data);
    globalThis.postMessage({ ...look(rgba, w, h, data.codes), ms: performance.now() - t0 });
  } catch (e) {
    globalThis.postMessage({ error: String((e && e.message) || e) });
  }
};
