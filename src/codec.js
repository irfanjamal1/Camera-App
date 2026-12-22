// WebCodecs with the safety that real phones need: limits that ignore suspended time, a self test for encoders that
// never answer, decoders and encoders that are replaced half way when the system takes them away.

import { colrNclx } from './mp4io.js';
import { log } from './util.js';

const now = () => performance.now();
export const isWebKit = () => typeof navigator !== 'undefined' && /apple/i.test(navigator.vendor || '');

/** A time limit that counts only time in which the page was awake: iOS suspends it when the user leaves the app or locks the phone. */
export class Patience {
  constructor(ms) { this.reset(ms); }
  reset(ms = this.ms) { this.ms = this.left = ms; this.t = now(); }
  /** Call at least every 100 ms or so. */
  over() { const t = now(); this.left -= Math.min(250, t - this.t); this.t = t; return this.left <= 0; }
}

/** Runs a long job under such a limit. The job calls alive() whenever it gets on; the limit then starts again. */
export function patiently(job, ms, label) {
  const limit = new Patience(ms);
  return new Promise((resolve, reject) => {
    const id = setInterval(() => limit.over() && (clearInterval(id), reject(new Error(label + ' timed out'))), 100);
    Promise.resolve().then(() => job(() => limit.reset())).then(resolve, reject).finally(() => clearInterval(id));
  });
}

/**
 * Yields { rank, frame } in presentation order. Survives decoder errors by continuing at a later key frame.
 * again: waited for after an error, before the next decoder is opened; may throw to end it.
 */
export async function* decodeInOrder(blob, v, plan, stats, { hold = 4, stallMs = 6000, corrupt = null, from: firstRank = 0, again = null } = {}) {
  const N = plan.count;
  const cfg = { codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description };
  const ready = new Map();
  let dec = null, failed = null, fed = 0, flushed = false, wake = null, start = 0, retriedAt = -1;
  let floor = 0; // pictures before this rank cannot come any more
  let stalls = 0;
  const PILE = 8; // so many later pictures without the expected one: it is lost (Apple's encoders reorder by one or two)
  const idxOfRank = new Array(N);
  plan.rank.forEach((r, i) => (idxOfRank[r] = i));
  const poke = () => wake && wake();
  const wait = (ms) => new Promise((r) => { const id = setTimeout(done, ms); function done() { clearTimeout(id); wake = null; r(); } wake = done; });
  let next = firstRank; // rank expected next
  if (next) { fed = idxOfRank[next]; while (fed > 0 && !v.key[plan.k0 + fed]) fed--; start = fed; }
  const open = () => {
    const d = new VideoDecoder({
      output: (f) => {
        if (d !== dec) return f.close();
        const r = Math.round(f.timestamp / 1000);
        if (r < next || ready.has(r)) f.close();
        else ready.set(r, f);
        poke();
      },
      error: (e) => { if (d === dec) ((failed = e), poke()); },
    });
    if ('ondequeue' in d) d.ondequeue = poke;
    d.configure(cfg);
    const old = dec;
    dec = d;
    try { if (old && old.state !== 'closed') old.close(); } catch { /* already closed */ }
  };
  let block = null, blockAt = 0;
  const sample = async (i) => {
    const o = v.off[i], e = o + v.size[i];
    if (!block || o < blockAt || e > blockAt + block.length) {
      const t0 = now();
      blockAt = o;
      block = new Uint8Array(await blob.slice(o, Math.max(e, Math.min(blob.size, o + 2e6))).arrayBuffer());
      stats.read += now() - t0;
    }
    return block.subarray(o - blockAt, e - blockAt);
  };
  open();
  try {
    const idle = new Patience(stallMs);
    while (next < N) {
      const f = ready.get(next);
      if (f) {
        ready.delete(next);
        yield { rank: next++, frame: f };
        idle.reset(); // the time the caller took does not count
        continue;
      }
      // Frames after the expected one have piled up: the expected one was lost.
      if (next < floor || (ready.size && (flushed || ready.size >= PILE))) { next++; stats.lost++; continue; }
      if (flushed && !ready.size) { stats.lost += N - next; break; }
      if (failed) {
        if (again) await again();
        failed = null;
        if (++stats.decoderErrors > 24) throw new Error('decoder keeps failing');
        const want = idxOfRank[next];
        let from = want;
        if (retriedAt !== next) {
          // A call or the lock screen ends a decoder too. Go back to the key frame before the missing picture: nothing is lost.
          retriedAt = next;
          while (from > 0 && !v.key[plan.k0 + from]) from--;
        } else {
          // The same picture fails twice: the data is damaged. Go on at the next key frame.
          from = Math.max(want, start) + 1;
          while (from < N && !v.key[plan.k0 + from]) from++;
        }
        if (from >= N) flushed = true;
        else {
          start = fed = from;
          floor = N;
          for (let i = from; i < N; i++) if (plan.rank[i] < floor) floor = plan.rank[i];
          open();
        }
        continue;
      }
      let progressed = false;
      while (!failed && fed < N && dec.decodeQueueSize < 4 && ready.size < (ready.has(next) ? hold : PILE)) {
        const i = plan.k0 + fed;
        const key = !!v.key[i];
        let data = await sample(i);
        if (corrupt) data = corrupt(data, fed);
        if (failed) break;
        try {
          dec.decode(new EncodedVideoChunk({ type: key || fed === 0 ? 'key' : 'delta', timestamp: plan.rank[fed] * 1000, data }));
        } catch (e) { failed = e; break; }
        fed++;
        progressed = true;
      }
      if (fed >= N && !flushed && !failed) {
        const d = dec;
        d.flush().then(() => { if (d === dec) ((flushed = true), poke()); }, (e) => { if (d === dec && !failed) ((failed = e), poke()); });
        fed = N + 1; // flush only once
      }
      if (progressed || ready.has(next)) idle.reset();
      if (ready.has(next) || failed) continue;
      const t0 = now();
      await wait(50);
      stats.waitDecode += now() - t0;
      if (idle.over()) { // no answer and no error either
        if (++stalls > 2) throw new Error('decoder stalled');
        failed = new Error('decoder stalled');
        idle.reset();
      }
    }
  } finally {
    for (const f of ready.values()) f.close();
    const d = dec;
    dec = null;
    try { if (d && d.state !== 'closed') d.close(); } catch { /* already closed */ }
  }
}

/**
 * Can a VideoFrame be made straight from the WebGL canvas? Before Safari 17.4 it fails or holds an older picture (WebKit bug 255988).
 * Checked once with a coloured frame. If not, frames go through a 2D canvas, which costs a read-back to the CPU.
 */
export function directCapture(pass) {
  const gl = pass.gl;
  try {
    for (const c of [[1, 0, 0], [0, 0, 1]]) {
      gl.clearColor(c[0], c[1], c[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const f = new VideoFrame(pass.canvas, { timestamp: 0 });
      const p = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(4, 4) : Object.assign(document.createElement('canvas'), { width: 4, height: 4 });
      const g = p.getContext('2d', { willReadFrequently: true });
      g.drawImage(f, 0, 0, 4, 4);
      f.close();
      const d = g.getImageData(2, 2, 1, 1).data;
      if (Math.abs(d[0] - c[0] * 255) > 60 || Math.abs(d[2] - c[2] * 255) > 60) return false;
    }
    return true;
  } catch { return false; }
}

/** Source for the encoder: the WebGL canvas itself, or a 2D copy of it. */
export function grabber(pass, w, h, force2d) {
  if (!force2d && directCapture(pass)) return { canvas: pass.canvas, grab() {}, direct: true };
  const canvas = typeof document === 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d', { alpha: false });
  return { canvas, grab() { g.drawImage(pass.canvas, 0, 0); }, direct: false };
}

export const bytes = (d) => (d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
const level = (w, h, fps) => {
  const mbs = Math.ceil(w / 16) * Math.ceil(h / 16);
  const rate = mbs * fps;
  return mbs <= 3600 && rate <= 108000 ? '1f' : mbs <= 8192 && rate <= 245760 ? '28' : mbs <= 8704 && rate <= 522240 ? '2a' : '33';
};
export async function encoderConfig(w, h, fps, bitrate, latencyMode = 'quality', baseline = false) {
  const l = level(w, h, fps);
  for (const codec of baseline ? ['avc1.42e0' + l, 'avc1.42e033'] : ['avc1.6400' + l, 'avc1.4d00' + l, 'avc1.42e0' + l, 'avc1.640033']) {
    const cfg = { codec, width: w, height: h, bitrate, framerate: Math.round(fps), latencyMode, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch { /* next */ }
  }
  throw new Error('no H.264 encoder for ' + w + 'x' + h);
}

/** Compares two avcC records. The level may differ (bytes 3 and 11): some encoders raise it with the bit rate, and decoders do not care. */
const sameFormat = (a, b) => a.length === b.length && a.every((x, i) => x === b[i] || i === 3 || i === 11);

export class Encoder {
  constructor(cfg, stats, opt = {}) {
    this.stats = stats;
    this.opt = opt;
    this.sent = 0;
    this.chunks = []; // { ts, key, size, blob, off }
    this.open = []; // data not yet moved into a Blob
    this.openBytes = 0;
    this.error = null;
    this.wake = null;
    this.cfg = cfg;
    this.rate = cfg.bitrate;
    this.mark = 0;
    this.start();
  }
  start() {
    const enc = new VideoEncoder({
      output: (c, meta) => {
        if (enc !== this.enc) return;
        const u = new Uint8Array(c.byteLength);
        c.copyTo(u);
        const dc = meta && meta.decoderConfig && meta.decoderConfig.description ? meta.decoderConfig : null;
        if (dc && !this.config) this.config = dc;
        else if (dc) {
          const a = bytes(this.config.description), b = bytes(dc.description);
          if (!sameFormat(a, b)) { // one file has one format: nothing of this may get in
            this.error = this.error || new Error('the encoder changed its format');
            return this.poke();
          }
          if (b[3] > a[3]) this.config = dc;
        }
        this.chunks.push({ ts: c.timestamp, key: c.type === 'key' ? 1 : 0, size: u.length, data: u });
        this.openBytes += u.length;
        if (this.openBytes > 8e6) this.spill();
        this.poke();
      },
      error: (e) => { if (enc === this.enc) { this.error = e; this.poke(); } },
    });
    if ('ondequeue' in enc) enc.ondequeue = () => this.poke();
    enc.configure(this.rate === this.cfg.bitrate ? this.cfg : { ...this.cfg, bitrate: this.rate });
    this.enc = enc;
  }
  /**
   * WebKit's encoder measures its bit rate by the wall clock (webrtc BitrateAdjuster, .5 to .95): a clip encoded several times
   * faster than it plays gets little more than half the bits asked for. Called before every key frame: compares what came out with
   * what was wanted and asks for more. A new bit rate alone does not restart the encoder, but it forces a key frame.
   */
  steer() {
    const n = this.chunks.length, m = this.mark;
    if (!(this.opt.steer === undefined ? isWebKit() : this.opt.steer) || n - m < 24) return;
    let b = 0;
    for (let i = m; i < n; i++) b += this.chunks[i].size;
    const span = ((this.chunks[n - 1].ts - this.chunks[m].ts) / 1e6) * ((n - m) / (n - m - 1));
    this.mark = n;
    const want = this.cfg.bitrate;
    const next = Math.round(Math.min(2.1 * want, Math.max(want, (this.rate * want * span) / (b * 8))));
    if (Math.abs(next - this.rate) <= 0.08 * this.rate) return;
    this.rate = next;
    this.enc.configure({ ...this.cfg, bitrate: next });
    this.stats.steered = (this.stats.steered || 0) + 1;
  }
  /** iOS takes the hardware encoder away when the user leaves the app. A new one goes on; everything encoded so far stays. */
  restart() {
    this.close();
    this.error = null;
    this.start();
  }
  poke() { const w = this.wake; this.wake = null; if (w) w(); }
  /** Encoded data goes into a Blob every few megabytes, so a long clip does not sit in the JavaScript heap. */
  spill() {
    const list = this.chunks.filter((c) => c.data);
    const b = new Blob(list.map((c) => c.data));
    let o = 0;
    for (const c of list) { c.blob = b; c.off = o; o += c.size; c.data = null; }
    this.openBytes = 0;
  }
  /** Waits for a free place in the queue. The first output gets its own limit: a software H.264 High encoder in WebKit may never answer. */
  async room(max = 3, stallMs = 6000, firstMs = isWebKit() ? 2500 : 15000) {
    const t0 = now();
    const limit = new Patience(this.chunks.length ? stallMs : this.opt.firstMs || firstMs);
    while (!this.error && this.enc.encodeQueueSize > max) {
      await new Promise((r) => { const id = setTimeout(r, 40); this.wake = () => { clearTimeout(id); r(); }; });
      if (limit.over()) throw Object.assign(new Error('encoder stalled'), { code: 'encoder-stall' });
    }
    this.stats.waitEncode += now() - t0;
    if (this.error) throw this.error;
  }
  encode(canvas, ts, dur, key) {
    const f = new VideoFrame(canvas, { timestamp: ts, duration: dur, alpha: 'discard' });
    try { this.enc.encode(f, { keyFrame: key }); } catch (e) { this.error = this.error || e; throw e; } finally { f.close(); }
    this.sent++;
  }
  /** @param {(() => void) | null} alive called for everything that still comes out */
  async finish(stallMs = 8000, alive = null) {
    const t0 = now();
    const limit = new Patience(stallMs);
    let done = false, failure = null;
    const end = this.enc.flush().then(() => { done = true; }, (e) => { done = true; failure = e; });
    while (!done) {
      const n = this.chunks.length;
      await Promise.race([end, new Promise((r) => setTimeout(r, 100))]);
      if (this.chunks.length > n) (limit.reset(), alive && alive());
      if (!done && limit.over()) throw Object.assign(new Error('encoder stalled in flush'), { code: 'encoder-stall' });
    }
    if (failure && !this.error) throw failure;
    this.stats.waitEncode += now() - t0;
    if (this.error) throw this.error;
    if (!this.chunks.length || !this.config) throw new Error('encoder produced nothing');
  }
  close() { try { if (this.enc.state !== 'closed') this.enc.close(); } catch { /* ignore */ } }
}

/**
 * Does this encoder answer at all? isConfigSupported() says yes for encoders that swallow every frame (WebKit bugs 324827, 334769).
 * The stall needs five or more frames queued before the first output, so eight are sent.
 * Resolves to the time in ms, -1: no answer, -2: it failed (which says little: iOS ends encoders when the app is left).
 */
export async function probeEncoder(cfg, limitMs = 1500) {
  const c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(cfg.width, cfg.height) : Object.assign(document.createElement('canvas'), { width: cfg.width, height: cfg.height });
  const g = c.getContext('2d');
  const t0 = now();
  let e = null, out = 0;
  try {
    e = new VideoEncoder({ output: () => out++, error: () => {} });
    e.configure(cfg);
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? '#456' : '#654';
      g.fillRect(i * 8, 0, 64, 64);
      const f = new VideoFrame(c, { timestamp: i * 33333, duration: 33333 });
      e.encode(f, { keyFrame: !i });
      f.close();
    }
    let failed = false;
    const end = e.flush().catch(() => { failed = true; });
    await patiently(() => end, limitMs, 'Encoder self test');
    return failed ? -2 : out === 8 ? now() - t0 : -1;
  } catch (x) { return /timed out/.test(x.message) ? -1 : -2; } finally {
    try { if (e && e.state !== 'closed') e.close(); } catch { /* already closed */ }
  }
}

// High profile gives the best picture, but may be the encoder that never answers. It is tried out once, and the answer is kept for this
// version of the browser. Only for two weeks: an app on the Home Screen does not tell its version, so an iOS update goes unnoticed.
const MEMO = 'cam.h264';
const MEMO_MS = 14 * 86400e3;
let high = null; // true or false once known
let asking = null; // the test that is running

function recall() {
  if (high !== null) return;
  try {
    const m = JSON.parse(localStorage.getItem(MEMO));
    const age = m ? Date.now() - m.at : -1;
    if (m && m.ua === navigator.userAgent && age >= 0 && age < MEMO_MS && typeof m.high === 'boolean') high = m.high;
  } catch { /* nothing kept, or storage is not allowed */ }
}

export function keepHigh(ok) {
  high = ok;
  try { localStorage.setItem(MEMO, JSON.stringify({ ua: navigator.userAgent, at: Date.now(), high: ok })); } catch { /* tried out again next time */ }
}

/** H.264 settings that are known to work here: High profile if its encoder answers, else Constrained Baseline, which always does. */
export async function h264(w, h, fps, bitrate) {
  const cfg = await encoderConfig(w, h, fps, bitrate);
  if (cfg.codec.startsWith('avc1.42')) return cfg;
  recall();
  if (high === null) {
    asking = asking || probeEncoder(cfg, isWebKit() ? 2500 : 8000).then((ms) => {
      asking = null;
      log('video encoder self test', cfg.codec, ms === -1 ? 'no answer' : ms < 0 ? 'failed' : Math.round(ms) + ' ms');
      if (ms > -2) keepHigh(ms >= 0);
    });
    await asking;
  }
  return high ? cfg : encoderConfig(w, h, fps, bitrate, 'quality', true);
}

const CP = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const CT = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 };
const CM = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 };
/** Colour label for a file. WebKit always reports "full range" but converts canvas pixels to video range: say what is in the file. */
export function colourLabel(config) {
  const cs = config && config.colorSpace;
  return isWebKit() || !cs || !cs.primaries ? colrNclx(1, 1, 1, false) : colrNclx(CP[cs.primaries] || 1, CT[cs.transfer] || 1, CM[cs.matrix] || 1, !!cs.fullRange);
}
