// Enhance: a finished recording is decoded, steadied, cleaned and encoded again, on the phone. The sound is copied as it is.
//
// One pass over the file. What is in memory at any time: the frames whose path ahead is not known yet (about half a second)
// and two seconds of encoded data; everything older already lies in Blobs, which the system keeps on disk.
//
// iOS takes codecs and the graphics context away when the user leaves the app. The job then goes on behind the last picture
// that came out: the measured path and tone are kept, a few frames before that point are decoded again to warm up.

import { readMp4, wrapMp4, passthroughAudio, videoEntry } from './mp4io.js';
import { bytes, colourLabel, decodeInOrder, Encoder, encoderConfig, grabber, h264, keepHigh, patiently } from './codec.js';
import { planFrames, playable, priming } from './tidy.js';
import { Gpu } from './photo/gl.js';
import { Filter, unpackTiles } from './video/filter.js';
import { fit, Path, STILL } from './video/path.js';
import { Tone } from './video/tone.js';

const now = () => performance.now();
const VTS = 90000;
const KEY_EVERY = 2; // seconds between key frames
const WARM = 10; // frames that fill the noise filter again after a break
const QUEUE_BYTES = 100e6; // graphics memory for the frames that wait for their path (six at least, whatever their size); four more are on their way
const REST_MS = 3000; // when the camera is needed for longer than that, memory and codecs are given back meanwhile
const SILENCE_MS = 40000; // no sign of life for so long (time in the background does not count): the job is given up
const MOST_PIXELS = 3840 * 2160;
const MOST_WORK = 10 * 60 * 30 * 1920 * 1080; // ten minutes of Full HD at 30 frames per second

/** Could this browser do it at all? (Safari 16.4 and later) */
export const enhanceSupported = () =>
  typeof VideoDecoder === 'function' && typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' && typeof WebGL2RenderingContext === 'function';

/** An error whose message is meant for the user. */
const refuse = (text) => Object.assign(new Error(text), { code: 'refused' });
const stopped = () => new DOMException('stopped', 'AbortError');

/**
 * Looks at a recording before anything is started.
 * @param {Blob} blob
 * @param {{space?: number}} o space: free storage in bytes, if known
 * @returns {Promise<object>} what enhance() needs. Throws an error with code 'refused' and a text for the user.
 */
export async function examine(blob, { space = Infinity } = {}) {
  const movie = await readMp4(blob).catch(() => null);
  const v = movie && movie.video;
  if (!v || !v.n || !v.width) throw refuse('This kind of video cannot be enhanced.');
  const transfer = v.colr && v.colr.length > 15 && v.colr[8] === 110 ? v.colr[14] * 256 + v.colr[15] : 1; // 'nclx'
  if (/^h[ev][vc]1\.[A-C]?2\./.test(v.codec) || transfer === 16 || transfer === 18) throw refuse('HDR videos cannot be enhanced.');
  const w = v.width & ~1;
  const h = v.height & ~1;
  const plan = planFrames(v);
  const frames = plan.time.size;
  if (frames < 5) throw refuse('This video is too short to enhance.');
  if (w * h > MOST_PIXELS) throw refuse('This video is too large to enhance (4K is the limit).');
  const most = MOST_WORK / (w * h);
  if (frames > most) throw refuse('This video is too long to enhance. The limit at this size is ' + Math.floor((most * plan.step) / 60) + ' minutes.');
  const known = await VideoDecoder.isConfigSupported({ codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description }).catch(() => null);
  if (!known || !known.supported) throw refuse('This phone cannot open the picture track of this video.');
  const fps = Math.min(120, 1 / plan.step);
  let size = 0;
  for (const s of v.size) size += s;
  const seconds = plan.at[plan.at.length - 1] + plan.step;
  const bitrate = Math.round(Math.min(40e6, Math.max(3e6, w * h * Math.max(24, fps) * 0.2, ((size * 8) / seconds) * (v.codec.startsWith('avc') ? 1 : 1.5))));
  if ((bitrate * seconds) / 8 + blob.size > space * 0.9) throw refuse('Not enough free storage to enhance this video.'); // the database writes the original once more beside the new file
  return { movie, v, plan, w, h, fps, frames, bitrate, seconds };
}

/**
 * @param {Blob} blob
 * @param {{signal?: AbortSignal, onProgress?: (share: number) => void, hold?: () => Promise<void> | null, created?: number,
 *   space?: number, steady?: boolean, tone?: boolean, filter?: object, bitrate?: number}} opt
 *   hold: asked before every frame; the job waits as long as it returns something to wait for (somebody is taking a picture).
 *   If that takes long it gives its memory back and starts again behind the last picture
 * @returns {Promise<{blob: Blob, first: HTMLCanvasElement, stats: object}>} first: the first picture, small and upright
 */
export async function enhance(blob, opt = {}) {
  const job = new Job(blob, await examine(blob, opt), opt);
  try {
    return await patiently((alive) => {
      job.alive = alive;
      return job.run();
    }, SILENCE_MS, 'Enhancing');
  } finally {
    job.over = true;
    job.close();
  }
}

class Job {
  constructor(blob, source, opt) {
    Object.assign(this, source, { blob, opt });
    this.ranks = [...this.plan.time.keys()]; // the frames that are shown, in order
    this.order = new Map(this.ranks.map((r, i) => [r, i]));
    this.at = this.plan.at;
    const look = Math.max(6, Math.min(Math.round(this.fps / 2), 24, Math.floor(QUEUE_BYTES / (this.w * this.h * 2))));
    this.path = new Path(this.w, this.h, { look });
    this.tone = new Tone(look);
    this.motion = STILL;
    this.views = []; // correction and tone of every frame that has been drawn once
    this.tones = [];
    this.drawn = new Set(); // what the decoder could not read is not in it
    this.stats = { read: 0, waitDecode: 0, waitEncode: 0, lost: 0, decoderErrors: 0, encoderErrors: 0, graphicsErrors: 0, stalls: 0, rests: 0, frames: this.frames, look, crop: 0 };
    this.breath = now();
  }

  async run() {
    const { w, h, fps, stats, opt } = this;
    const t0 = now();
    let cfg = opt.config || (await h264(w, h, fps, opt.bitrate || this.bitrate));
    this.enc = new Encoder(cfg, stats, opt);
    for (let breaks = 0, from = 0, had = 0; ; ) {
      try {
        await this.pass(from);
        break;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        const { enc } = this;
        const graphics = this.g && this.g.lost;
        if (e.code === 'encoder-stall' && !enc.chunks.length && stats.stalls < 2) {
          // an encoder that never answers: a simpler profile, then the mode for live video
          keepHigh(false);
          cfg = await encoderConfig(w, h, fps, cfg.bitrate, stats.stalls++ ? 'realtime' : 'quality', true);
          enc.close();
          this.enc = new Encoder(cfg, stats, opt);
          from = 0;
          continue;
        }
        if (e.code === 'rest') {
          stats.rests++;
          enc.close();
        } else {
          if (enc.chunks.length > had + 60) breaks = 0; // it got on well since the last one: a long video may meet many
          had = enc.chunks.length;
          if (++breaks > 4 || !(graphics || enc.error || e.code === 'encoder-stall' || /graphics/.test(e.message))) throw e;
          if (enc.error || e.code === 'encoder-stall') stats.encoderErrors++;
          else stats.graphicsErrors++;
        }
        this.dropGraphics();
        await this.awake();
        const last = enc.chunks.length ? enc.chunks[enc.chunks.length - 1].ts + 500 : -1; // WebKit may shift times by a microsecond
        from = this.at.findIndex((t) => t * 1e6 > last);
        if (from < 0) break;
        enc.restart();
      }
    }
    const out = await this.pack(cfg);
    stats.total = now() - t0;
    return { blob: out, first: this.first, stats };
  }

  /** Decode, clean, draw and encode from frame `from` to the end. */
  async pass(from) {
    const { blob, v, plan, opt, stats, path, enc } = this;
    this.openGraphics();
    const { g, filter, out } = this;
    await g.ready();
    let ring = []; // cleaned frames waiting for their path
    let reads = []; // measurements on their way back
    let lastKey = -1e9;
    const collect = async (most) => {
      while (reads.length > most) {
        const r = reads.shift();
        const [flow, px] = await r;
        filter.learn(px);
        this.sigma = filter.sigma;
        this.measured(fit(unpackTiles(flow, filter), [STILL, this.motion]).m, px);
      }
    };
    const draw = async (keep) => {
      while (ring.length > keep) {
        const { i, y, c } = ring[0];
        for (let k; (k = this.views.length) <= i; ) { // also for pictures that the decoder has left out
          const view = path.next();
          if (!view) return;
          this.views.push(opt.steady === false ? { ...STILL, zoom: 1 } : view);
          this.tones.push(opt.tone === false ? undefined : this.tone.at(k, this.gap(k)));
        }
        ring.shift();
        if (i >= from) {
          filter.show({ y, c }, this.views[i], this.tones[i]);
          out.grab();
          if (!this.first) this.first = this.thumb(out.canvas);
          this.drawn.add(i);
          const key = i === from || this.at[i] - lastKey >= KEY_EVERY;
          if (key) {
            lastKey = this.at[i];
            enc.spill();
            enc.steer();
          }
          enc.encode(out.canvas, Math.round(this.at[i] * 1e6), Math.round(plan.step * 1e6), key);
          stats.crop = Math.max(stats.crop, 1 - 1 / this.views[i].zoom);
          await enc.room();
          if (opt.onProgress) opt.onProgress((i + 1) / this.frames);
        }
        g.free(y, c);
      }
    };
    for await (const { rank, frame } of decodeInOrder(blob, v, plan, stats, { ...opt, from: this.ranks[Math.max(0, from - WARM)], again: () => this.again() })) {
      const i = this.order.get(rank);
      if (i === undefined) {
        frame.close();
        continue;
      }
      let r;
      try {
        await this.turn();
        if (g.lost) throw new Error('graphics context lost');
        r = filter.push(frame);
      } finally {
        frame.close();
      }
      ring.push({ i, y: r.y, c: r.c });
      if (path.m.length + reads.length < i) {
        // Pictures that the decoder has left out: the movement up to here counts for this one.
        await collect(0);
        while (path.m.length < i) this.measured(STILL, null);
      }
      if (i >= path.m.length + reads.length) {
        if (r.flow) {
          const read = Promise.all([g.read(r.flow), g.read(r.stats)]);
          read.catch(() => {}); // looked at when its turn comes
          reads.push(read);
        } else this.measured(STILL, null);
      }
      g.free(r.flow, r.stats);
      await collect(i < 6 ? 0 : 3); // the first frames set the noise level
      await draw(1); // the newest one is still needed to clean the next
    }
    await collect(0);
    path.ended = true;
    await draw(0);
    await enc.finish();
  }

  measured(m, px) {
    this.motion = m;
    this.path.add(m, this.gap(this.path.m.length) * 30);
    this.tone.add(px);
  }

  /** Seconds since the frame before. */
  gap(i) {
    return i ? this.at[i] - this.at[i - 1] : this.plan.step;
  }

  /**
   * Between two frames: stop if asked to, wait while the camera is needed, and let the page react to the user.
   * Throws 'rest' when the wait gets long, and at once in the background, where iOS ends large apps first: see run().
   */
  async turn() {
    this.check();
    const { hold } = this.opt;
    const t0 = now();
    for (let wait; (wait = hold && hold()); this.check()) {
      if (document.hidden || now() - t0 > REST_MS) throw Object.assign(new Error('resting'), { code: 'rest' });
      await wait;
    }
    if (now() - this.breath > 12) {
      await new Promise((r) => setTimeout(r, 0));
      this.breath = now();
      this.check();
    }
  }

  check() {
    if (this.over || (this.opt.signal && this.opt.signal.aborted)) throw stopped();
    this.alive();
  }

  /** The decoder has failed. If that is because the app has been left (known a moment later), it is not the fault of the data. */
  async again() {
    await new Promise((r) => setTimeout(r, 300));
    await this.turn();
  }

  /** After a break: not before the page is in front again and the camera is free, or everything would be taken away once more. */
  async awake() {
    const { hold } = this.opt;
    do {
      this.check();
      await new Promise((r) => setTimeout(r, 300));
    } while (document.hidden || (hold && hold()));
  }

  openGraphics() {
    if (this.g && !this.g.lost) this.dropGraphics();
    const canvas = Object.assign(document.createElement('canvas'), { width: this.w, height: this.h });
    this.g = new Gpu(canvas);
    this.filter = new Filter(this.g, this.w, this.h, this.opt.filter);
    this.filter.sigma = this.sigma || null;
    this.out = grabber({ canvas, gl: this.g.gl }, this.w, this.h, this.opt.force2d);
  }

  dropGraphics() {
    if (!this.g) return;
    this.stats.memory = Math.max(this.stats.memory || 0, this.g.peak);
    const x = this.g.gl.getExtension('WEBGL_lose_context');
    if (x) x.loseContext(); // Safari frees the memory only then
    this.g.canvas.width = this.g.canvas.height = 1;
    if (this.out) this.out.canvas.width = this.out.canvas.height = 1; // where it is a copy (see grabber)
    this.g = this.out = this.filter = null;
  }

  close() {
    this.dropGraphics();
    if (this.enc) this.enc.close();
  }

  /** Small upright copy of the canvas, for the gallery. The rotation of a recording stands in its header only. */
  thumb(canvas) {
    const m = this.v.matrix ? new DataView(this.v.matrix.buffer, this.v.matrix.byteOffset) : null;
    const [a, b, c, d] = m ? [0, 4, 12, 16].map((p) => Math.sign(m.getInt32(p))) : [1, 0, 0, 1];
    const s = Math.min(1, 720 / Math.max(this.w, this.h));
    const w = Math.round(this.w * s);
    const h = Math.round(this.h * s);
    const out = Object.assign(document.createElement('canvas'), b ? { width: h, height: w } : { width: w, height: h });
    const x = out.getContext('2d', { alpha: false });
    x.setTransform(a, b, c, d, a + c < 0 ? out.width : 0, b + d < 0 ? out.height : 0);
    x.drawImage(canvas, 0, 0, w, h);
    // Read it once, now. Chrome draws only when somebody reads; the graphics context would be gone by then, and it would wait for ever.
    x.getImageData(0, 0, 1, 1);
    return out;
  }

  /**
   * The new file. Its body is made of whole Blobs (two seconds of picture, then the sound that belongs to them) and never of
   * slices: WebKit stores the whole source of a slice in its place, and the file would come back broken after a restart.
   */
  async pack(cfg) {
    const { enc, blob, movie, v, w, h, plan, opt } = this;
    enc.spill();
    const ts = enc.chunks.map((c) => Math.round((c.ts * VTS) / 1e6));
    for (let i = 1; i < ts.length; i++) if (ts[i] <= ts[i - 1]) throw new Error('encoder output is reordered');
    if (this.drawn.size < this.frames * 0.9 - 1) throw new Error('too many pictures cannot be read'); // better the recording as it is
    if (ts.length < this.drawn.size * 0.98 - 1) throw new Error('the encoder left out pictures');
    ts[0] = 0;
    const video = {
      type: 'video', timescale: VTS, width: w, height: h, matrix: v.matrix, language: v.language,
      entry: videoEntry({ codec: cfg.codec, width: w, height: h, description: bytes(enc.config.description), colr: colourLabel(enc.config) }),
      size: enc.chunks.map((c) => c.size), key: enc.chunks.map((c) => c.key), dur: ts.map((x, i) => (i + 1 < ts.length ? ts[i + 1] - x : Math.round(plan.step * VTS))), off: [],
    };
    const a = movie.audio;
    const sound = a && { ...passthroughAudio(blob, a, priming(opt)), off: [] };
    const body = [];
    let end = 0;
    let s = 0; // next sound sample
    for (let i = 0; i < enc.chunks.length; ) {
      const part = enc.chunks[i].blob;
      for (; i < enc.chunks.length && enc.chunks[i].blob === part; i++) video.off.push(end + enc.chunks[i].off);
      body.push(part);
      end += part.size;
      if (!sound) continue;
      const until = i < enc.chunks.length ? (ts[i] / VTS) * a.timescale + a.dts[0] : Infinity;
      const list = [];
      while (s < a.n && a.dts[s] < until) {
        // neighbours are read together
        let k = s + 1;
        while (k < a.n && a.dts[k] < until && a.off[k] === a.off[k - 1] + a.size[k - 1]) k++;
        const to = a.off[k - 1] + a.size[k - 1];
        list.push(new Uint8Array(await blob.slice(a.off[s], to).arrayBuffer()));
        for (; s < k; s++) {
          sound.off.push(end);
          end += a.size[s];
        }
      }
      if (list.length) body.push(new Blob(list));
    }
    const out = wrapMp4(sound ? [video, sound] : [video], new Blob(body), { created: opt.created || movie.created || 0 });
    // The original goes only after the new file has been read back and accepted.
    const check = await readMp4(out);
    if (!check.video || check.video.n !== video.size.length || (sound && (!check.audio || check.audio.n !== a.n))) throw new Error('the new file is not complete');
    if (!(await playable(out))) throw new Error('the player does not accept the new file');
    return out;
  }
}
