// MP4 files from pictures we draw ourselves (time-lapse, slo-mo): H.264 from WebCodecs, the container from mp4io.js.
// MediaRecorder cannot do this, because it stamps every picture with the time it arrived.

import { log } from './util.js';
import { Encoder, h264, encoderConfig, keepHigh, colourLabel, bytes } from './codec.js';
import { wrapMp4, videoEntry } from './mp4io.js';

const VTS = 90000; // ticks per second in the file
const KEY_US = 2e6; // a key frame every two seconds of playing time

export const webCodecsAvailable = () =>
  typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';

/** Tries the encoder out ahead of the first recording, so that the tap finds it ready. */
export const warmEncoder = (width, height, fps = 30) => h264(width, height, fps, 8e6);

export class Mp4Encoder {
  /**
   * @param {{width: number, height: number, fps?: number, bitrate?: number, created?: number}} o width/height must be even;
   *   created: when the recording began (ms), Photos sorts by it
   */
  static async create(o) {
    if (!webCodecsAvailable()) throw new Error('Video encoder not available in this browser');
    const { width, height } = o;
    const fps = o.fps || 30;
    const bitrate = o.bitrate || Math.round(Math.min(40e6, Math.max(3e6, width * height * fps * 0.2)));
    const cfg = await h264(width, height, fps, bitrate).catch((e) => {
      log('mp4 encoder', e);
      throw new Error('This browser cannot make MP4 videos'); // no H.264 encoder; every iPhone has one
    });
    const enc = new Mp4Encoder();
    Object.assign(enc, { width, height, fps, created: o.created || 0, codec: cfg.codec });
    enc.frames = 0; // pictures handed over
    enc.chunks = 0; // pictures that made it into the file
    enc.duration = 0; // of the file, in seconds
    enc.times = []; // when each picture is shown (microseconds)
    enc.lastKey = -Infinity;
    enc.lost = 0;
    enc.began = 0;
    // Second net under the self test: what to go on with if High profile falls silent after all.
    enc.spare = cfg.codec.startsWith('avc1.42') ? null : await encoderConfig(width, height, fps, bitrate, 'quality', true).catch(() => null);
    enc.stats = { waitEncode: 0 };
    enc.enc = new Encoder(cfg, enc.stats);
    log('mp4 encoder', cfg.codec, width + 'x' + height, fps + 'fps', Math.round(bitrate / 1e6) + 'Mbps');
    return enc;
  }

  /** Pictures waiting in the encoder; callers use this to shed load. */
  get backlog() {
    const e = this.enc && this.enc.enc;
    return e && e.state === 'configured' ? e.encodeQueueSize : 0;
  }

  /**
   * Encode one picture from a canvas.
   * @param {HTMLCanvasElement} canvas  @param {number} timestampUs presentation time in microseconds
   */
  add(canvas, timestampUs, key = false) {
    const e = this.enc;
    if (!e) throw new Error('Encoder closed');
    const ts = Math.round(timestampUs);
    if (!this.began) this.began = performance.now();
    if (this.spare && !e.chunks.length && e.sent >= 24 && performance.now() - this.began > 2500) {
      keepHigh(false);
      this._renew('no answer from ' + e.cfg.codec, this.spare);
    } else if (e.error) this._renew(e.error);
    try {
      this._encode(canvas, ts, key);
    } catch (x) {
      this._renew(x);
      this._encode(canvas, ts, true);
    }
    this.times.push(ts);
    this.frames++;
  }

  _encode(canvas, ts, key) {
    if (key || ts - this.lastKey >= KEY_US) {
      key = true;
      this.lastKey = ts;
      this.enc.steer();
    }
    this.enc.encode(canvas, ts, Math.round(1e6 / this.fps), key);
  }

  /** iOS can take the encoder away half way (a call, another app). A new one goes on; everything encoded so far stays. */
  _renew(why, cfg = null) {
    const e = this.enc;
    // Three in a row without a single picture: it will not come back.
    this.lost = e.chunks.length > this.chunks ? 1 : this.lost + 1;
    this.chunks = e.chunks.length;
    if (this.lost > 3) throw why instanceof Error ? why : new Error(String(why));
    log('video encoder: starting a new one', why);
    if (cfg) {
      e.cfg = cfg;
      this.codec = cfg.codec;
      this.spare = null;
    }
    e.restart();
    this.lastKey = -Infinity; // it has to begin with a key frame
  }

  /**
   * Finish and return the MP4 as a Blob.
   * @param {number[] | null} times  better presentation times for the pictures handed over, in the same order (microseconds)
   * @param {(() => void) | null} alive  called whenever the encoder gets on
   */
  async finish(times = null, alive = null) {
    const e = this.enc;
    if (!e) throw new Error('Encoder closed');
    try {
      // An encoder that fails or stops answering must not take the pictures with it that are already encoded.
      await e.finish(undefined, alive).catch((x) => log('encoder flush', x));
      if (!e.chunks.length || !e.config) throw e.error || new Error('Nothing was recorded');
      return this._file(e, times || this.times);
    } finally {
      this.close();
    }
  }

  _file(e, times) {
    e.spill();
    const list = e.chunks;
    // Which picture is it? Times can come back from WebKit a microsecond early, and pictures can be missing after a loss.
    let k = 0;
    const at = list.map((c) => {
      while (k + 1 < this.times.length && this.times[k + 1] <= c.ts + 2) k++;
      return times[k];
    });
    const ts = at.map((t) => Math.round(((t - at[0]) * VTS) / 1e6));
    for (let i = 1; i < ts.length; i++) if (ts[i] <= ts[i - 1]) ts[i] = ts[i - 1] + 1;
    const n = ts.length;
    const last = Math.round(n > 1 ? Math.min(ts[n - 1] - ts[n - 2], VTS / 5) : VTS / this.fps);
    // The encoded data lies in whole Blobs of a few megabytes, one after the other.
    const parts = [];
    let base = 0;
    const off = list.map((c) => {
      if (c.blob !== parts[parts.length - 1]) {
        if (parts.length) base += parts[parts.length - 1].size;
        parts.push(c.blob);
      }
      return base + c.off;
    });
    this.chunks = n;
    this.duration = (ts[n - 1] + last) / VTS;
    const { width, height } = this;
    const entry = videoEntry({ codec: this.codec, width, height, description: bytes(e.config.description), colr: colourLabel(e.config) });
    const track = { type: 'video', timescale: VTS, width, height, entry, size: list.map((c) => c.size), key: list.map((c) => c.key), off, dur: ts.map((t, i) => (i + 1 < n ? ts[i + 1] - t : last)) };
    return wrapMp4([track], new Blob(parts), { created: this.created });
  }

  close() {
    if (this.enc) this.enc.close();
    this.enc = null;
  }
}
