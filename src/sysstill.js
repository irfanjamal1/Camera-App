// Experimental: still capture through the system photo pipeline (ImageCapture.takePhoto, iOS 18.4+).
// The system pipeline uses a real flash and does its own noise reduction, but the browser does not
// say how the returned JPEG is oriented relative to the live view. So the photo is compared with the
// live frame and rotated/flipped to match; if the comparison is not conclusive the caller falls back
// to the ordinary live-view capture.

import { withTimeout, makeCanvas, log } from './util.js';
import { graySquare } from './frame.js';

export const systemStillSupported = () => typeof window.ImageCapture === 'function';

const N = 32;

// The 8 ways a rectangle can be turned/flipped: optional horizontal flip, then clockwise rotation.
const TRANSFORMS = [];
for (const flip of [false, true]) for (const rot of [0, 90, 180, 270]) TRANSFORMS.push({ rot, flip });

function transformSquare(src, t) {
  const out = new Float32Array(N * N);
  for (let Y = 0; Y < N; Y++) {
    for (let X = 0; X < N; X++) {
      let x;
      let y;
      if (t.rot === 0) {
        x = X;
        y = Y;
      } else if (t.rot === 90) {
        x = Y;
        y = N - 1 - X;
      } else if (t.rot === 180) {
        x = N - 1 - X;
        y = N - 1 - Y;
      } else {
        x = N - 1 - Y;
        y = X;
      }
      if (t.flip) x = N - 1 - x;
      out[Y * N + X] = src[y * N + x];
    }
  }
  return out;
}

/** Zero-mean normalised cross-correlation: 1 = same picture regardless of brightness/contrast. */
function zncc(a, b) {
  let ma = 0;
  let mb = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 1e-6 && db > 1e-6 ? num / Math.sqrt(da * db) : 0;
}

/**
 * Decide how the photo must be turned to match the live frame.
 * @returns {{t: {rot: number, flip: boolean}, confident: boolean, best: number, second: number}}
 */
export function matchOrientation(frameGray, photoGray, sameShape) {
  const scored = TRANSFORMS.filter((t) => (t.rot === 90 || t.rot === 270) !== sameShape).map((t) => ({
    t,
    c: zncc(frameGray, transformSquare(photoGray, t)),
  }));
  scored.sort((a, b) => b.c - a.c);
  const best = scored[0];
  const second = scored[1];
  return {
    t: best.t,
    best: best.c,
    second: second ? second.c : -1,
    confident: best.c >= 0.5 && best.c - (second ? second.c : -1) >= 0.07,
  };
}

const memKey = (front, portrait) => 'cam.sys.' + (front ? 'f' : 'b') + (portrait ? 'p' : 'l');

function remember(front, portrait, t) {
  try {
    localStorage.setItem(memKey(front, portrait), t.rot + (t.flip ? 'f' : ''));
  } catch {
    /* ignore */
  }
}

function recall(front, portrait) {
  try {
    const v = localStorage.getItem(memKey(front, portrait));
    const m = v && /^(0|90|180|270)(f?)$/.exec(v);
    return m ? { rot: Number(m[1]), flip: m[2] === 'f' } : null;
  } catch {
    return null;
  }
}

/** Draw `img` turned by `t` into a new canvas. */
export function orient(img, iw, ih, t) {
  const swap = t.rot === 90 || t.rot === 270;
  const c = makeCanvas(swap ? ih : iw, swap ? iw : ih);
  const ctx = c.getContext('2d', { alpha: false });
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((t.rot * Math.PI) / 180);
  if (t.flip) ctx.scale(-1, 1);
  ctx.drawImage(img, -iw / 2, -ih / 2);
  return c;
}

/**
 * Take a system still.
 * @param {{camera: object, video: HTMLVideoElement, flash: 'off'|'auto'|'on'}} o
 * @returns {Promise<null | {blob: Blob, img: HTMLImageElement, w: number, h: number,
 *                          t: {rot: number, flip: boolean}, release: () => void}>}
 *          null when the result cannot be trusted (caller should use the live-view capture)
 */
export async function systemStill(o) {
  const { camera, video } = o;
  const track = camera.track;
  if (!systemStillSupported() || !track || track.readyState !== 'live') return null;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const frameGray = graySquare(video, vw, vh, N);

  let blob;
  try {
    // Serialised with other camera reconfiguration: iOS 26.4 can misbehave if they overlap.
    blob = await camera.exclusive(() => {
      const ic = new window.ImageCapture(track);
      const settings = {};
      if (camera.hasTorch) settings.fillLightMode = o.flash === 'on' ? 'flash' : o.flash === 'auto' ? 'auto' : 'off';
      return withTimeout(ic.takePhoto(settings), 6000, 'System capture');
    });
  } catch (e) {
    log('takePhoto failed', e);
    return null;
  }
  if (!blob || blob.size < 2000) return null;

  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch (e) {
    URL.revokeObjectURL(url);
    log('system photo decode', e);
    return null;
  }
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const sameShape = iw >= ih === vw >= vh;
  const photoGray = graySquare(img, iw, ih, N);
  const m = matchOrientation(frameGray, photoGray, sameShape);
  const portrait = vh > vw;
  let t = m.t;
  if (m.confident) remember(camera.front, portrait, t);
  else {
    const known = recall(camera.front, portrait);
    if (!known || (known.rot === 90 || known.rot === 270) === sameShape) {
      log('system photo orientation unclear', { best: m.best, second: m.second });
      URL.revokeObjectURL(url);
      return null;
    }
    t = known;
  }
  log('system photo', { iw, ih, t, best: +m.best.toFixed(2), second: +m.second.toFixed(2) });
  return { blob, img, w: iw, h: ih, t, release: () => URL.revokeObjectURL(url) };
}
