// Lossless clean-up of a recording: real durations, even frame timing, index at the start of the file. Nothing is decoded.

import { readMp4, ptsOf, wrapMp4, passthroughAudio } from './mp4io.js';
import { isWebKit, patiently } from './codec.js';
import { log, perf } from './util.js';

const VTS = 90000;
const median = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0);
/** Samples of AAC priming to assume when the file does not say: 2112 for Safari's own recordings (Apple TN2258, WebKit bug 328200). */
export const priming = (opt) => (opt.priming !== undefined ? opt.priming : isWebKit() ? 2112 : 0);

/**
 * WebKit stamps recorded frames with the time of the last audio buffer (steps of about 21 ms), so evenly captured
 * frames play unevenly. A local straight-line fit over +-0.4 s restores the camera's cadence. Real gaps are kept.
 */
export function retime(t, half = 12) {
  const n = t.length;
  if (n < 10) return t.slice();
  const lag = [];
  for (let i = 8; i < n; i++) lag.push((t[i] - t[i - 8]) / 8);
  const T = median(lag);
  if (!(T > 0.004 && T < 0.25)) return t.slice();
  const out = new Array(n);
  const gap = Math.max(0.1, 3.2 * T);
  for (let a = 0; a < n; ) {
    let b = a + 1;
    while (b < n && t[b] - t[b - 1] <= gap) b++;
    for (let i = a; i < b; i++) {
      const lo = Math.max(a, i - half);
      const hi = Math.min(b - 1, i + half);
      const m = hi - lo + 1;
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let k = lo; k <= hi; k++) {
        const x = k - i;
        sx += x; sy += t[k]; sxx += x * x; sxy += x * t[k];
      }
      const den = m * sxx - sx * sx;
      const fit = m < 4 || !den ? t[i] : (sy * sxx - sx * sxy) / den;
      out[i] = Math.abs(fit - t[i]) < 0.045 ? fit : t[i]; // never move a frame visibly against the sound
    }
    a = b;
  }
  for (let i = 1; i < n; i++) if (out[i] < out[i - 1] + T * 0.2) out[i] = Math.min(out[i - 1] + T * 0.2, t[i] + 0.045);
  return out;
}

/** What to decode, which frames to keep and when to show them. */
export function planFrames(v, { smooth = true } = {}) {
  let k0 = v.key.indexOf(1);
  if (k0 < 0) k0 = 0; // no sync flags at all: let the decoder decide
  const pts = [];
  for (let i = k0; i < v.n; i++) pts.push(ptsOf(v, i));
  let order = pts.map((_, i) => i); // presentation order
  if (v.cts.some((x) => x)) order.sort((a, b) => pts[a] - pts[b] || a - b);
  else for (let i = 1; i < pts.length; i++) pts[i] = Math.max(pts[i], pts[i - 1]); // no reordering: a step back is an error in the file
  const rank = new Array(order.length);
  order.forEach((i, r) => (rank[i] = r));
  // Frames that arrived before the microphone all carry time 0 (plus microseconds): only the last of them is shown.
  // Equal times later on are real frames (60 fps against 21 ms audio steps); retime() spreads them again.
  let lead = 0;
  while (lead + 1 < order.length && pts[order[lead + 1]] - pts[order[0]] < 0.002) lead++;
  const keep = order.map((i, r) => r >= lead && pts[i] > -0.002);
  // A long pile later on: something took the microphone away (an alarm, a call), and since iOS 18.4 the recorder's clock stands still
  // without sound. The film cuts to the last of these frames, as the sound does. Piles of 60 fps and late sound are about ten frames.
  for (let a = lead, b; a < order.length; a = b) {
    for (b = a + 1; b < order.length && pts[order[b]] - pts[order[b - 1]] < 0.002; ) b++;
    if (b - a > 30) keep.fill(false, a, b - 1);
  }
  const kept = [];
  keep.forEach((y, r) => y && kept.push(r));
  let raw = kept.map((r) => pts[order[r]]);
  if (raw[0] > 10) raw = raw.map((x) => x - raw[0]); // host-clock times (WebKit bug 216832): the offset to the sound is lost, start at 0
  const at = smooth ? retime(raw) : raw.slice();
  if (at.length) at[0] = 0; // the first picture is shown from the start, so sound and picture keep their offset
  for (let i = 1; i < at.length; i++) if (at[i] <= at[i - 1]) at[i] = at[i - 1] + 0.001;
  const step = median(at.slice(1).map((x, i) => x - at[i])) || 1 / 30;
  const time = new Map();
  kept.forEach((r, i) => time.set(r, at[i]));
  return { k0, rank, count: order.length, time, step, raw, at, dropped: order.length - kept.length };
}

/** Maxima of slices, so that no call gets too many arguments. */
const chunked = (a) => { const o = []; for (let i = 0; i < a.length; i += 1000) o.push(Math.max(...a.slice(i, i + 1000))); return o; };

/**
 * The same recording behind a new header: real durations, even frame timing, index first. Nothing is decoded and nothing is copied.
 * Throws if anything does not add up; the caller then keeps the original (see tidied).
 * @param {Blob} blob
 * @param {{created?: number, seconds?: number, smooth?: boolean, priming?: number, alive?: () => void}} opt
 *   created: date to use if the file carries none (ms); seconds: how long the recording ran
 */
export async function tidy(blob, opt = {}) {
  const t0 = performance.now();
  const mp4 = await readMp4(blob, opt);
  const v = mp4.video;
  if (!v || !v.n) throw new Error('there is no picture track');
  if (mp4.tracks.some((t) => t.n && t !== v && t !== mp4.audio)) throw new Error('there is a track this app does not know');
  const plan = planFrames(v, { smooth: opt.smooth !== false });
  const n = plan.count;
  // Every frame stays (later ones refer to it); frames that must not be seen get the shortest possible time.
  const byRank = new Array(n);
  let last = 0;
  for (let r = 0; r < n; r++) last = byRank[r] = plan.time.has(r) ? Math.max(Math.round(plan.time.get(r) * VTS), r ? last + 1 : 0) : r ? last + 1 : 0;
  const idx = [...Array(n).keys()].map((i) => i + plan.k0);
  // Decode times are the sorted presentation times; with B-frames the difference goes into ctts and the edit list.
  const ahead = Math.max(0, ...chunked(idx.map((_, i) => byRank[i] - byRank[plan.rank[i]])));
  const cts = ahead ? idx.map((_, i) => byRank[plan.rank[i]] - byRank[i] + ahead) : null;
  const step = Math.round(plan.step * VTS);
  const tracks = [{
    type: 'video', timescale: VTS, width: v.width, height: v.height, matrix: v.matrix, language: v.language, entry: v.entry,
    size: idx.map((i) => v.size[i]), key: idx.map((i) => v.key[i]), off: idx.map((i) => v.off[i]),
    dur: byRank.map((x, i) => (i + 1 < n ? byRank[i + 1] - x : step)), cts, mediaTime: ahead, play: byRank[n - 1] + step,
  }];
  if (mp4.audio) tracks.push(passthroughAudio(blob, mp4.audio, priming(opt)));
  const duration = tracks[0].play / VTS;
  if (opt.seconds && duration > opt.seconds * 1.1 + 3) throw new Error('it would play longer than it was recorded');
  if (opt.seconds && duration < opt.seconds * 0.8 - 3) throw new Error('a part of the recording was not found');
  const out = wrapMp4(tracks, blob, { created: mp4.created || opt.created || 0 });
  const reads = mp4.reads;
  await verify(out, blob, tracks);
  return { blob: out, duration, ms: performance.now() - t0, reads, frames: n, source: mp4 };
}

/** Reads the new index back: every sample has to be found exactly where the recorder put it. */
async function verify(out, blob, tracks) {
  const m = await readMp4(out);
  const head = out.size - blob.size;
  for (const t of tracks) {
    const r = m[t.type];
    if (!r || r.n !== t.size.length) throw new Error('the new index does not list every sample');
    for (let i = 0; i < r.n; i++) if (r.off[i] - head !== t.off[i] || r.size[i] !== t.size[i]) throw new Error('the new index points to the wrong place');
  }
}

/** Asks the browser's own player. Only a refusal counts: iOS may not load a video that nobody has tapped on. */
export function playable(blob, ms = 3000) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const done = (ok) => {
      clearTimeout(timer);
      v.onloadedmetadata = v.onerror = null;
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    const timer = setTimeout(() => done(true), ms);
    v.onloadedmetadata = () => done(v.videoWidth > 0);
    v.onerror = () => done(false);
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.src = url;
  });
}

/**
 * What goes into the gallery: the tidied recording, or the file exactly as the recorder wrote it when anything is in doubt.
 * Never fails. @returns {Promise<{blob: Blob, duration?: number}>}
 */
export async function tidied(blob, opt = {}) {
  if (!/mp4/.test(blob.type)) return { blob }; // WebM from other browsers stays as it is
  try {
    const t = await patiently((alive) => tidy(blob, { ...opt, alive }), 8000, 'Tidying');
    if (!(await playable(t.blob))) throw new Error('the player does not accept the new file');
    perf('tidy', { ms: t.ms, frames: t.frames, reads: t.reads, header: t.blob.size - blob.size });
    return t;
  } catch (e) {
    log('tidy: the recording stays as it is', e);
    return { blob };
  }
}
