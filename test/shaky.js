// Test material for Enhance, loaded into the page by t13: noisy recordings by an unsteady hand (or on a tripod) whose truth
// is known, and a ruler for videos. The ruler looks at the pictures only; it knows nothing of what Enhance has measured.

import { readMp4, ptsOf, writeMp4, videoEntry } from '../src/mp4io.js';
import { bytes, colourLabel, decodeInOrder } from '../src/codec.js';
import { planFrames } from '../src/tidy.js';
import { Path } from '../src/video/path.js';
import { enhance, examine } from '../src/enhance.js';

export { enhance, examine };
export const W = 640, H = 360, FPS = 30;
const EDGE = 70; // the scene goes on beyond the picture
const MARKS = [[-250, -128], [250, -128], [250, 138], [-250, 138]]; // black discs on white squares, from the middle
const FIELDS = { grey: [-100, -108, '#969696'], orange: [20, -108, '#cd7d3c'], lines: [140, -108, null] }; // each 100 x 80
const CAR = [80, 46], LANE = 20, SPEED = 7; // a thing that drives past, over a patterned ground
const carAt = (i) => -330 + SPEED * i; // its left side
const brightness = (d, k) => 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2];
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length));

/** fine: small patches everywhere, so that no place looks like another one near by */
function world(fine = false) {
  const c = canvasOf(W + 2 * EDGE, H + 2 * EDGE), g = c.getContext('2d');
  let s = 7;
  const r = (a, b) => a + ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * (b - a);
  g.fillStyle = '#a0a59b';
  g.fillRect(0, 0, c.width, c.height);
  const [many, least, most] = fine ? [9000, 3, 14] : [420, 6, 46];
  for (let i = 0; i < many; i++) { // nothing here is darker than 95: only the marks are
    g.fillStyle = `rgb(${r(100, 215) | 0},${r(105, 205) | 0},${r(100, 215) | 0})`;
    g.fillRect(r(-20, c.width), r(-20, c.height), r(least, most), r(least, most));
  }
  g.translate(c.width / 2, c.height / 2);
  for (const [x, y, colour] of Object.values(FIELDS)) {
    g.fillStyle = colour || '#6e6e6e';
    g.fillRect(x - 50, y - 40, 100, 80);
    if (!colour) for (let k = -50; k < 50; k += 6) (g.fillStyle = '#c8c8c8'), g.fillRect(x + k, y - 40, 3, 80);
  }
  for (const [x, y] of MARKS) {
    g.fillStyle = '#fff';
    g.fillRect(x - 24, y - 24, 48, 48);
    g.fillStyle = '#000';
    g.beginPath();
    g.arc(x, y, 9, 0, 7);
    g.fill();
  }
  return c;
}

/** Out of a train window: so many pixels further with every picture. The scene starts again at its end. */
const along = (scene, pass, i) => [(pass * i) % scene.width, 0, 0];
const hand = (t) => [4 * Math.sin(6.9 * t) + 0.6 * Math.sin(23 * t + 1) + 0.1 * Math.sin(46 * t + 2), 3.2 * Math.sin(8.2 * t + 0.5) + 0.5 * Math.sin(27 * t) + 0.08 * Math.sin(51 * t + 1), 0.004 * Math.sin(5.6 * t) + 0.0007 * Math.sin(21 * t)]; // somebody walking

/** Picture i as it would be without noise. */
function paint(g, scene, i, [x, y, a]) {
  g.setTransform(1, 0, 0, 1, W / 2, H / 2);
  g.rotate(-a);
  g.translate(-x, -y);
  g.imageSmoothingQuality = 'high';
  g.drawImage(scene, -scene.width / 2, -scene.height / 2);
  if (x > EDGE) g.drawImage(scene, scene.width / 2, -scene.height / 2);
  g.fillStyle = '#3caaeb';
  g.fillRect(carAt(i), LANE - CAR[1] / 2, CAR[0], CAR[1]);
  return g.getImageData(0, 0, W, H);
}

/** A recording like the phone's: H.264 Baseline, a key frame every second, AAC sound. */
export async function record({ n = 60, tripod = false, noise = 7, pass = 0 } = {}) {
  const c = canvasOf(W, H), g = c.getContext('2d', { willReadFrequently: true }), scene = world(!!pass);
  const grain = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) grain[i] = noise * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(6.2832 * Math.random());
  const chunks = [];
  let config = null, failed = null;
  const enc = new VideoEncoder({ output: (x, m) => { const u = new Uint8Array(x.byteLength); x.copyTo(u); chunks.push({ u, key: x.type === 'key' ? 1 : 0 }); if (m && m.decoderConfig) config = m.decoderConfig; }, error: (e) => (failed = e) });
  enc.configure({ codec: 'avc1.42e01f', width: W, height: H, bitrate: 9e6, framerate: FPS, latencyMode: 'realtime', avc: { format: 'avc' } });
  for (let i = 0; i < n; i++) {
    const p = paint(g, scene, i, pass ? along(scene, pass, i) : tripod ? [0, 0, 0] : hand(i / FPS)), d = p.data;
    let k = (Math.random() * 65536) | 0;
    for (let q = 0; q < d.length; q += 4) {
      const v = grain[(k = (k + 1) & 65535)], j = k * 7;
      d[q] += v + 0.5 * grain[j & 65535];
      d[q + 1] += v + 0.25 * grain[(j + 3) & 65535];
      d[q + 2] += v + 0.5 * grain[(j + 5) & 65535];
      if (!(q % (W * 4))) k = (k + ((Math.random() * 65536) | 0)) & 65535;
    }
    g.putImageData(p, 0, 0);
    const f = new VideoFrame(c, { timestamp: Math.round((i * 1e6) / FPS), alpha: 'discard' });
    enc.encode(f, { keyFrame: i % FPS === 0 });
    f.close();
    while (enc.encodeQueueSize > 3 && !failed) await new Promise((r) => setTimeout(r, 3));
  }
  await enc.flush();
  enc.close();
  const video = { type: 'video', timescale: 90000, width: W, height: H, entry: videoEntry({ codec: 'avc1.42e01f', width: W, height: H, description: bytes(config.description), colr: colourLabel(config) }), size: chunks.map((x) => x.u.length), key: chunks.map((x) => x.key), dur: chunks.map(() => 90000 / FPS), part: (i, j) => chunks.slice(i, j).map((x) => x.u) };
  const sound = await beeps(n / FPS);
  return writeMp4(sound ? [video, sound] : [video]);
}

async function beeps(seconds) {
  const cfg = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 96000 };
  if (typeof AudioEncoder !== 'function' || !(await AudioEncoder.isConfigSupported(cfg)).supported) return null;
  const out = [];
  let config = null;
  const enc = new AudioEncoder({ output: (x, m) => { const u = new Uint8Array(x.byteLength); x.copyTo(u); out.push(u); if (m && m.decoderConfig) config = m.decoderConfig; }, error() {} });
  enc.configure(cfg);
  const data = Float32Array.from({ length: Math.round(seconds * 48000) }, (_, i) => 0.3 * Math.sin(i * 0.115) * (i % 24000 < 2400 ? 1 : 0.05));
  enc.encode(new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: data.length, numberOfChannels: 1, timestamp: 0, data }));
  await enc.flush();
  enc.close();
  const be = (...v) => v.flatMap((x) => [x >>> 24, (x >> 16) & 255, (x >> 8) & 255, x & 255]);
  const box = (type, body) => [...be(body.length + 8), ...[...type].map((x) => x.charCodeAt(0)), ...body];
  const asc = [...bytes(config.description)];
  const dec = [4, 15 + asc.length, 0x40, 0x15, 0, 0, 0, ...be(96000, 96000), 5, asc.length, ...asc];
  const esds = box('esds', [0, 0, 0, 0, 3, dec.length + 6, 0, 0, 0, ...dec, 6, 1, 2]);
  const entry = Uint8Array.from(box('mp4a', [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 16, 0, 0, 0, 0, 0xbb, 0x80, 0, 0, ...esds]));
  return { type: 'audio', timescale: 48000, entry, size: out.map((u) => u.length), dur: out.map(() => 1024), part: (i, j) => out.slice(i, j) };
}

const hash = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
export { hash };

/**
 * What a video is like. In tripod shots also how far patches behind and on the thing that drives past are from the clean picture;
 * where everything passes by, how far the whole picture is (off).
 */
export async function look(blob, { tripod = false, pass = 0 } = {}) {
  const movie = await readMp4(blob), v = movie.video, a = movie.audio, plan = planFrames(v);
  const g = canvasOf(W, H).getContext('2d', { willReadFrequently: true }), bare = canvasOf(W, H).getContext('2d', { willReadFrequently: true }), scene = (tripod || pass) && world(!!pass);
  const marks = MARKS.map(() => []), level = [], noise = [], lines = [], white = [], off = [], colour = [[], [], []];
  let edge = 255, trail = 0, inside = 0, i = 0;
  const box = (d, x, y, w, h) => { // mean and spread of the brightness
    let s = 0, q = 0;
    const n = w * h;
    for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) { const l = brightness(d, ((Math.round(y) + j) * W + Math.round(x) + k) * 4); s += l; q += l * l; }
    return { mean: s / n, spread: Math.sqrt(Math.max(0, q / n - (s / n) ** 2)) };
  };
  const stats = { read: 0, waitDecode: 0, lost: 0, decoderErrors: 0 };
  for await (const { frame } of decodeInOrder(blob, v, plan, stats)) {
    g.drawImage(frame, 0, 0, W, H);
    frame.close();
    const d = g.getImageData(0, 0, W, H).data;
    MARKS.forEach(([mx, my], m) => {
      let s = 0, sx = 0, sy = 0;
      const cx = W / 2 + 1.03 * mx, cy = H / 2 + 1.03 * my;
      for (let y = Math.max(0, cy - 42) | 0; y < Math.min(H, cy + 42); y++) for (let x = Math.max(0, cx - 42) | 0; x < Math.min(W, cx + 42); x++) {
        const w = Math.max(0, 62 - brightness(d, (y * W + x) * 4));
        s += w; sx += w * x; sy += w * y;
      }
      marks[m].push([sx / s, sy / s]);
      for (const [x, y] of [[-15, -15], [15, -15], [-15, 15], [15, 15]]) white.push(box(d, sx / s + x - 2, sy / s + y - 2, 5, 5).mean);
    });
    const at = ([x, y]) => [W / 2 + 1.03 * x - 20, H / 2 + 1.03 * y - 14, 40, 28];
    const grey = box(d, ...at(FIELDS.grey));
    level.push(grey.mean);
    noise.push(grey.spread);
    lines.push(box(d, ...at(FIELDS.lines)).spread);
    const [ox, oy, ow, oh] = at(FIELDS.orange).map(Math.round);
    const p = g.getImageData(ox, oy, ow, oh).data;
    for (let c = 0; c < 3; c++) { let s = 0; for (let q = c; q < p.length; q += 4) s += p[q]; colour[c].push(s / (ow * oh)); }
    for (let x = 0; x + 16 <= W; x += 16) edge = Math.min(edge, box(d, x, 0, 16, 2).mean, box(d, x, H - 2, 16, 2).mean);
    for (let y = 0; y + 16 <= H; y += 16) edge = Math.min(edge, box(d, 0, y, 2, 16).mean, box(d, W - 2, y, 2, 16).mean);
    if (pass && i >= 3) {
      const clean = paint(bare, scene, i, along(scene, pass, i)).data, e = [];
      for (let k = 0; k < d.length; k += 28) e.push(brightness(d, k) - brightness(clean, k));
      off.push(rms(e));
    }
    if (tripod && i >= 12) {
      const clean = paint(bare, scene, i, [0, 0, 0]).data, left = W / 2 + carAt(i), top = H / 2 + LANE - 20;
      const worst = (x0, x1) => {
        let m = 0;
        for (let x = x0; x + 10 <= x1; x += 10) if (x >= 4 && x + 14 <= W) for (let y = top; y < top + 40; y += 10) m = Math.max(m, Math.abs(box(d, x, y, 10, 10).mean - box(clean, x, y, 10, 10).mean));
        return m;
      };
      trail = Math.max(trail, worst(left - 90, left - 5));
      inside = Math.max(inside, worst(left + 5, left + CAR[0] - 5));
    }
    i++;
  }
  const jerk = marks.flatMap((m) => m.slice(2).map((q, k) => Math.hypot(q[0] - 2 * m[k + 1][0] + m[k][0], q[1] - 2 * m[k + 1][1] + m[k][1])));
  const wander = marks.flatMap((m) => m.map((q) => Math.hypot(q[0] - m[0][0], q[1] - m[0][1])));
  const mean = (x) => x.reduce((s, y) => s + y, 0) / x.length;
  const settled = (x) => x.slice(8); // the filter needs a few frames
  const steps = level.slice(1).map((x, k) => Math.abs(x - level[k]));
  const sound = [];
  if (a) for (let k = 0; k < a.n; k++) sound.push(blob.slice(a.off[k], a.off[k] + a.size[k]));
  return {
    pictures: i, lost: stats.lost, shake: rms(jerk), wander: Math.max(...wander), noise: rms(settled(noise)), lines: mean(settled(lines)), flicker: Math.max(...steps.slice(4)), level: mean(settled(level)), white: mean(white), off: mean(off),
    rgb: colour.map((x) => mean(settled(x))), edge, trail, inside, duration: plan.at[plan.at.length - 1] + plan.step, times: plan.at,
    sound: a ? { samples: a.n, first: ptsOf(a, 0), last: ptsOf(a, a.n - 1), hash: await hash(new Blob([await new Blob(sound).arrayBuffer()])) } : null, w: v.width, h: v.height, size: blob.size,
  };
}

const views = [];
const next = Path.prototype.next;
Path.prototype.next = function () { const r = next.call(this); if (r) views.push(r); return r; };

/** Enhance, and how far beyond the rim of the picture it has reached (0 or less: never). */
export async function run(blob, opt = {}) {
  views.length = 0;
  const r = await enhance(blob, opt);
  let beyond = -1e9, zoom = 1;
  for (const m of views) {
    zoom = Math.max(zoom, m.zoom);
    for (const [x, y] of [[-W, -H], [W, -H], [W, H], [-W, H]]) beyond = Math.max(beyond, Math.abs(m.a * x - m.b * y + 2 * m.x) / 2 - W / 2, Math.abs(m.b * x + m.a * y + 2 * m.y) / 2 - H / 2);
  }
  return { blob: r.blob, first: r.first, stats: r.stats, zoom, beyond, still: views.every((m) => m.a === 1 && !m.b && !m.x && !m.y) };
}

/** Video encoders of which some die. fault.dies(no, picture): asked before each picture. */
export const fault = { dies: () => false, made: 0 };
const Real = window.VideoEncoder;
export function badEncoders(on = true) {
  fault.made = 0;
  window.VideoEncoder = !on ? Real : class {
    static isConfigSupported(c) { return Real.isConfigSupported(c); }
    constructor(io) { this.no = ++fault.made; this.i = 0; this.io = io; this.real = new Real(io); }
    get state() { return this.real.state; }
    get encodeQueueSize() { return this.real.encodeQueueSize; }
    set ondequeue(f) { this.real.ondequeue = f; }
    get ondequeue() { return null; }
    configure(c) { this.real.configure(c); }
    encode(f, o) {
      if (this.real.state === 'configured' && fault.dies(this.no, this.i++)) { this.real.close(); setTimeout(() => this.io.error(new DOMException('taken away', 'EncodingError')), 0); }
      if (this.real.state === 'configured') this.real.encode(f, o);
    }
    flush() { return this.real.state === 'configured' ? this.real.flush() : Promise.reject(new DOMException('closed', 'InvalidStateError')); }
    close() { if (this.real.state !== 'closed') this.real.close(); }
  };
}

/** A file that claims to be long or large; nobody looks into its pictures. */
export async function claim(like, w, h, n) {
  const v = (await readMp4(like)).video, data = new Uint8Array(1);
  return writeMp4([{ type: 'video', timescale: 90000, width: w, height: h, entry: videoEntry({ codec: v.codec, width: w, height: h, description: v.description, colr: null }), size: new Array(n).fill(1), key: new Array(n).fill(1), dur: new Array(n).fill(3000), part: (i, j) => [new Uint8Array(j - i)] }]);
}
