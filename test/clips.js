// Test material for recordings, loaded into the page by t17: pictures that carry their own number, files in the shape Safari's
// recorder gives them, and video encoders that misbehave the way WebKit's bug reports describe.

import { readMp4, ptsOf } from '../src/mp4io.js';
import { Mp4Encoder } from '../src/mp4.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- pictures with a number ------------------------------------------------------------------

const BITS = [0, 1, 2, 3, 4, 5, 6, 7];
const slot = (b) => 0.06 + b * 0.11;

/** Paints 0-255 as eight black or white blocks. */
export function paint(g, n, w = g.canvas.width, h = g.canvas.height) {
  g.fillStyle = '#345';
  g.fillRect(0, 0, w, h);
  for (const b of BITS) {
    g.fillStyle = (n >> b) & 1 ? '#fff' : '#000';
    g.fillRect(w * slot(b), h * 0.3, w * 0.09, h * 0.4);
  }
}

export function board(w = 640, h = 360) {
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d', { alpha: false });
  return { canvas, paint: (n) => paint(g, n) };
}

/** Which numbers does the browser's own player show at these times? @param {number} turn degrees the picture was filmed at */
export async function seen(blob, times, turn = 0) {
  const v = Object.assign(document.createElement('video'), { muted: true, playsInline: true, src: URL.createObjectURL(blob) });
  await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('the player refuses the file: ' + v.error.message)); });
  const w = turn ? v.videoHeight : v.videoWidth, h = turn ? v.videoWidth : v.videoHeight;
  const g = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
  const n = [];
  for (const t of times) {
    const seeked = new Promise((r) => (v.onseeked = r));
    const painted = new Promise((r) => v.requestVideoFrameCallback(r));
    v.currentTime = t;
    await Promise.race([seeked, sleep(15000)]);
    await Promise.race([painted, sleep(700)]); // on a busy machine the picture of the last place is still there after "seeked"
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 60; i++) { // "seeked" can come a moment before there is a picture to draw
      g.save();
      g.translate(w / 2, h / 2);
      g.rotate((-turn * Math.PI) / 180);
      g.drawImage(v, -v.videoWidth / 2, -v.videoHeight / 2);
      g.restore();
      if (g.getImageData(w >> 1, h >> 1, 1, 1).data[3]) break;
      await sleep(50);
    }
    n.push(BITS.reduce((s, b) => s | (g.getImageData(Math.round(w * (slot(b) + 0.045)), h >> 1, 1, 1).data[0] > 128 ? 1 << b : 0), 0));
  }
  const out = { n, w: v.videoWidth, h: v.videoHeight, duration: v.duration };
  URL.revokeObjectURL(v.src);
  return out;
}

/** A clip of n numbered pictures from the app's own encoder. at(i): time of picture i in seconds. */
export async function clip(n, { w = 640, h = 360, fps = 30, bitrate = 2e6, created = 0, at = (i) => i / fps, gap = 0, before = null } = {}) {
  const e = await Mp4Encoder.create({ width: w, height: h, fps, bitrate, created });
  const b = board(w, h);
  for (let i = 0; i < n; i++) {
    b.paint(i);
    if (before) await before(i, e);
    e.add(b.canvas, at(i) * 1e6);
    while (e.backlog > 6) await sleep(2);
    if (gap) await sleep(gap);
  }
  const blob = await e.finish();
  return { blob, codec: e.codec, handed: e.frames, written: e.chunks, duration: e.duration };
}

/** A file exactly as the browser's recorder writes it, with a tone. The number shown counts steps of 50 ms. */
export async function recorded(seconds) {
  const b = board();
  const ac = new AudioContext();
  const tone = ac.createOscillator();
  const out = ac.createMediaStreamDestination();
  tone.connect(out);
  tone.start();
  const rec = new MediaRecorder(new MediaStream([...b.canvas.captureStream().getVideoTracks(), ...out.stream.getAudioTracks()]), { mimeType: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', videoBitsPerSecond: 3e6 });
  const pieces = [];
  rec.ondataavailable = (e) => e.data.size && pieces.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  b.paint(0);
  rec.start(1000);
  const t0 = performance.now();
  for (let t = 0; t < seconds * 1000; t = performance.now() - t0) {
    b.paint((t / 50) & 255);
    await sleep(15);
  }
  rec.stop();
  await done;
  ac.close();
  return new Blob(pieces, { type: 'video/mp4' });
}

/** Changes bytes in the header of a file. change(bytes, view, at) gets the place after every occurrence of the box name. */
export async function patched(blob, name, change) {
  const u = new Uint8Array(await blob.arrayBuffer());
  for (let p = 4; p < Math.min(u.length, 65536); p++) if (String.fromCharCode(...u.subarray(p, p + 4)) === name) change(u, new DataView(u.buffer), p + 4);
  return new Blob([u], { type: blob.type });
}

/** The same file as if the phone had been held upright: a quarter turn, noted in the header only. */
export const turned = (blob) =>
  patched(blob, 'tkhd', (u, d, at) => {
    const m = at + (u[at] ? 52 : 40);
    if (d.getUint32(m + 36)) [0, 65536, 0, -65536, 0, 0, d.getUint32(m + 40), 0, 0x40000000].forEach((v, i) => d.setInt32(m + i * 4, v));
  });

/** What is in a file: times and key frames of the pictures, bytes of both tracks. */
export async function look(blob) {
  const m = await readMp4(blob);
  const v = m.video, a = m.audio;
  const hash = async (t) => {
    if (!t) return '';
    const all = new Uint8Array(await blob.arrayBuffer());
    let x = 2166136261;
    for (let i = 0; i < t.n; i++) for (let p = t.off[i]; p < t.off[i] + t.size[i]; p++) x = Math.imul(x ^ all[p], 16777619);
    return (x >>> 0).toString(16);
  };
  const list = (t) => (t ? Array.from({ length: t.n }, (_, i) => ptsOf(t, i)) : []);
  return {
    fragmented: m.fragmented, created: m.created, tracks: m.tracks.map((t) => t.type), pictures: v.n, times: list(v), keys: v.key.flatMap((k, i) => (k ? [i] : [])),
    matrix: String(v.matrix), colour: v.colr ? [...v.colr].slice(8).join() : '', sound: a ? a.n : 0, soundTimes: list(a), picturesHash: await hash(v), soundHash: await hash(a),
  };
}

/** Pixels of a small part of a canvas. By way of a canvas made for reading: the ones of the app are not, and Chrome says so. */
let glass = null;
function peek(canvas, x, y, w, h) {
  if (!glass || glass.canvas.width !== w || glass.canvas.height !== h) glass = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
  glass.drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return glass.getImageData(0, 0, w, h).data;
}

// ---- time-lapse and slo-mo --------------------------------------------------------------------

/** A canvas that passes for the camera's <video>. */
const camera = (w = 320, h = 180) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  Object.defineProperties(c, { videoWidth: { value: w }, videoHeight: { value: h } });
  c.requestVideoFrameCallback = () => {}; // pictures are handed over by hand
  return c;
};

/** Brightness of the background in a time-lapse. light(i): exposure of picture i. Something bright moves through the picture. */
export async function lapse(n, light) {
  const { Lapse } = await import('../src/lapse.js');
  const video = camera();
  const g = video.getContext('2d');
  const scene = (i) => {
    const grey = (v) => { const x = Math.round(Math.min(255, v * light(i))); return `rgb(${x},${x},${x})`; };
    g.fillStyle = grey(90);
    g.fillRect(0, 0, 320, 180);
    g.fillStyle = grey(140);
    g.fillRect(0, 120, 320, 60);
    g.fillStyle = grey(230);
    g.fillRect(((i * 23) % 260) + 30, 20, 60, 90);
  };
  const film = new Lapse({ video, interval: 1e9 });
  const at = () => peek(film.canvas, 8, 40, 1, 1)[0];
  scene(0);
  await film.start();
  const level = [at()];
  for (let i = 1; i < n; i++) {
    scene(i);
    film._capture();
    level.push(at());
    while (film.enc.backlog > 6) await sleep(2);
  }
  const { blob } = await film.stop();
  return { level, pictures: (await look(blob)).pictures };
}

/** Where a dot is in slo-mo pictures that moves evenly, when pictures reach the page up to 14 ms late. Distance from the even path (pixels). */
export async function slomo(told) {
  const { SloMo } = await import('../src/lapse.js');
  const video = camera(640, 64);
  const g = video.getContext('2d');
  const film = new SloMo({ video, factor: 4 });
  await film.start();
  film.loop.stop();
  const add = film.enc.add.bind(film.enc);
  const at = [];
  film.enc.add = (canvas, us) => {
    // Centre of the light: also right for two pictures blended into each other.
    const d = peek(canvas, 0, 32, 640, 1);
    let s = 0, x = 0;
    for (let i = 0; i < 640; i++) (s += d[i * 4]), (x += d[i * 4] * i);
    at.push([us / 1000, x / s]);
    add(canvas, us);
  };
  for (let i = 0; i < 24; i++) {
    const taken = 1000 + (i * 1000) / 30;
    g.fillStyle = '#000';
    g.fillRect(0, 0, 640, 64);
    g.fillStyle = '#fff';
    g.fillRect(20 + i * 20, 0, 30, 64); // 20 pixels per picture
    film._frame(taken + 3 + ((i * 7) % 5) * 2.75, told ? { captureTime: taken } : undefined);
    while (film.enc.backlog > 6) await sleep(2);
  }
  await film.stop();
  const start = at[0][1];
  const miss = at.map(([ms, x]) => x - (start + (ms / 4) * 0.6)); // 20 pixels in 33.3 ms, played four times slower
  return { pictures: at.length, worst: Math.max(...miss) - Math.min(...miss) };
}

// ---- the two ways to paint the camera picture ---------------------------------------------------

/** Paints the same camera picture with WebGL and on a 2D canvas. @returns mean differences (0-255) */
export async function painters(video) {
  const real = HTMLCanvasElement.prototype.getContext;
  const context = (f) => (HTMLCanvasElement.prototype.getContext = f);
  const gl = await import('../src/paint.js?gl');
  const flat = await import('../src/paint.js?flat');
  const blind = await import('../src/paint.js?blind');
  const w = video.videoWidth, h = video.videoHeight;
  const a = gl.painter(video, w, h);
  context(function (kind, o) { return kind === 'webgl2' ? null : real.call(this, kind, o); });
  const b = flat.painter(video, w, h);
  context(real);
  const read = (p, mirror) => {
    p.draw(video, mirror);
    const g = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
    g.drawImage(p.canvas, 0, 0);
    return g.getImageData(0, 0, w, h).data;
  };
  const off = (x, y) => x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0) / (x.length * 0.75); // alpha is always the same
  const out = { gpu: [a.gpu, b.gpu], off: off(read(a, false), read(b, false)), mirrored: off(read(a, true), read(b, true)), wrong: off(read(a, true), read(b, false)) };
  a.free();
  b.free();
  // Some drivers take the picture and paint nothing.
  const upload = WebGL2RenderingContext.prototype.texImage2D;
  WebGL2RenderingContext.prototype.texImage2D = () => {};
  out.blind = blind.gpuPaints(video);
  WebGL2RenderingContext.prototype.texImage2D = upload;
  return out;
}

// ---- encoders that misbehave -------------------------------------------------------------------

const RealEncoder = window.VideoEncoder;
/** @type {{silent?: (codec: string) => boolean, dies?: (encoder: number, picture: number) => boolean}} */
export const fault = {};
export const made = []; // what was configured: codec and bit rate

export function badEncoders() {
  made.length = 0;
  let count = 0;
  window.VideoEncoder = class extends RealEncoder {
    constructor(o) {
      const out = o.output;
      let self = null;
      super({ output: (c, m) => self.mute || out(c, m), error: o.error });
      self = this;
      Object.assign(this, { fail: o.error, no: ++count, pictures: 0, mute: false });
    }
    configure(c) {
      made.push(c.codec + ' ' + c.bitrate);
      this.mute = !!(fault.silent && fault.silent(c.codec)); // takes every picture and never answers (bugs 324827, 334769)
      super.configure(c);
    }
    encode(f, o) {
      if (fault.dies && fault.dies(this.no, ++this.pictures)) {
        super.close();
        setTimeout(() => this.fail(new DOMException('Encoder lost', 'EncodingError')));
      } else super.encode(f, o);
    }
    flush() {
      return this.mute ? new Promise(() => {}) : super.flush();
    }
  };
}

/** An encoder that gives only a part of the bits it was asked for, like WebKit's when it runs faster than the clip plays. */
export function stingyEncoder(share) {
  made.length = 0;
  window.VideoEncoder = class {
    static isConfigSupported = async (config) => ({ supported: true, config });
    constructor(o) { Object.assign(this, { o, state: 'unconfigured', encodeQueueSize: 0, first: true }); }
    configure(c) { made.push(c.codec + ' ' + c.bitrate); Object.assign(this, { c, state: 'configured' }); }
    encode(f, { keyFrame }) {
      const data = new Uint8Array(Math.round((this.c.bitrate * share) / 8 / this.c.framerate));
      const meta = this.first ? { decoderConfig: { codec: this.c.codec, description: Uint8Array.of(1, 66, 224, 31, 255, 225, 0, 4, 103, 66, 224, 31, 1, 0, 2, 104, 206) } } : {};
      this.first = false;
      this.o.output(new EncodedVideoChunk({ type: keyFrame ? 'key' : 'delta', timestamp: f.timestamp, data }), meta);
    }
    async flush() {}
    close() { this.state = 'closed'; }
  };
}

export const goodEncoder = () => {
  window.VideoEncoder = RealEncoder;
  fault.silent = fault.dies = null;
};

/** Makes the page look like Safari to the app: some paths exist only there. */
export const asSafari = (on = true) => Object.defineProperty(navigator, 'vendor', { value: on ? 'Apple Computer, Inc.' : 'Google Inc.', configurable: true });
