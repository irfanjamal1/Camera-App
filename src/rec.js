// Real-time video recording (MediaRecorder).
//
// Two sources:
//  * the camera track itself (rear camera: efficient, full resolution);
//  * a canvas we draw every frame into (front camera, Cinematic). Drawing fixes the picture's
//    orientation in pixels, which sidesteps the iOS bug where front-camera recordings made straight
//    from the track can come out sideways (WebKit bug 323550).

import { log, even, sleep, FrameLoop } from './util.js';
import { patiently } from './codec.js';
import { painter } from './paint.js';
import { Take } from './rescue.js';

export function recorderAvailable() {
  return typeof MediaRecorder === 'function';
}

export function pickMime({ hevc = false, audio = true } = {}) {
  if (!recorderAvailable()) return '';
  const a = audio ? ',mp4a.40.2' : '';
  const o = audio ? ',opus' : '';
  const list = [];
  if (hevc) list.push('video/mp4;codecs=hvc1.1.6.L123.B0' + a);
  list.push(
    'video/mp4;codecs=avc1.640028' + a, // H.264 High: honoured up to iOS 18.3; from 18.4 on the recorder always writes Constrained Baseline
    'video/mp4;codecs=avc1' + a,
    'video/mp4',
    'video/webm;codecs=vp9' + o,
    'video/webm;codecs=vp8' + o,
    'video/webm'
  );
  for (const m of list) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* next */
    }
  }
  return '';
}

export const hevcRecordingSupported = () =>
  recorderAvailable() && MediaRecorder.isTypeSupported('video/mp4;codecs=hvc1.1.6.L123.B0,mp4a.40.2');

export function videoBitrate(w, h, fps, hevc = false) {
  const base = w * h * Math.max(24, fps) * 0.2;
  return Math.round(Math.min(45e6, Math.max(3e6, base)) * (hevc ? 0.62 : 1));
}

/** Microphone stream tuned for recording (no call-style processing). */
export const openMic = () =>
  navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    video: false,
  });

/**
 * The microphone. It is opened when a mode that records sound comes on screen, not at the tap: opening takes a moment, may ask for
 * permission, and since iOS 27 a recorder that starts after the tap's own handler is over gets no sound (WebKit bug 325916).
 * It is closed as soon as the mode is left, because an open microphone stops music and turns down the clips in the gallery.
 */
export class Mic {
  constructor() {
    this.stream = null;
    this.pending = null; // the request that is running
    this.wanted = false; // a mode with sound is on screen
    this.users = 0; // recordings that are not finished yet
    this.refused = false; // not asked again on its own
    this.allowed = false; // it was open before, so iOS most likely does not ask
    this.timer = 0; // a delayed close
  }

  /** The open track, if it is any good: a call mutes it, the system can end it. */
  get track() {
    const t = this.stream && this.stream.getAudioTracks()[0];
    return t && t.readyState === 'live' && !t.muted ? t : null;
  }

  /**
   * @param {boolean} again ask once more after a refusal (only when the user taps)
   * @returns {Promise<MediaStreamTrack | null>} null if it is not allowed or not there
   */
  async open(again = false) {
    this.wanted = true;
    this._stay();
    if (this.track || (this.refused && !again)) return this.track;
    if (!this.pending) {
      this.pending = openMic().then(
        (stream) => {
          this._set(stream);
          if (!this.timer) this._release(); // too late, the mode is gone
        },
        (e) => {
          log('mic', e);
          this.refused = e.name === 'NotAllowedError';
        }
      );
      this.pending.then(() => (this.pending = null));
    }
    await this.pending;
    return this.track;
  }

  /** Not needed any more. The delay saves reopening it when the camera is only switched. */
  close(delay = 0) {
    this.wanted = false;
    this._stay();
    if (delay) {
      this.timer = setTimeout(() => {
        this.timer = 0;
        this._release();
      }, delay);
    } else this._release();
  }

  _stay() {
    clearTimeout(this.timer);
    this.timer = 0;
  }

  /** Replaces a microphone that turned out to be dead. */
  renew() {
    this._set(null);
    if (this.wanted) this.open();
  }

  /** For one recording: { stream, track }. stopStream(stream) gives it back. */
  use() {
    const track = this.track;
    if (!track) return { stream: null, track: null };
    let back = false;
    const stop = () => {
      if (back) return;
      back = true;
      this.users--;
      this._release();
    };
    this.users++;
    return { track, stream: { getTracks: () => [{ stop }] } };
  }

  _set(stream) {
    if (this.stream !== stream) stopStream(this.stream);
    this.stream = stream;
    if (stream) this.allowed = true;
  }

  _release() {
    if (!this.wanted && !this.users) this._set(null);
  }
}

export function stopStream(stream) {
  if (!stream) return;
  for (const t of stream.getTracks()) {
    try {
      t.stop();
    } catch {
      /* ignore */
    }
  }
}

/** How long a recorder may run without producing any data before it counts as stalled. */
export const STALL_MS = 6000;

// Chrome and Edge often encode H.264 on the graphics chip, which can take two seconds or more to hand
// over its first frame (measured on Intel UHD 620). A recorder stopped before that writes a file with
// sound only. The MP4 header is written once every track has data, so until something bigger than the
// bare file-type box (36 bytes) has arrived the encoder may still be warming up.
const ENCODER_WARMUP_MS = 5000;
const HEADER_MIN_BYTES = 200;
const isChromium = typeof navigator !== 'undefined' && 'userAgentData' in navigator; // never Safari / iOS

export class Recording {
  /**
   * @param {{videoTrack: MediaStreamTrack, audioTrack?: MediaStreamTrack|null, mime: string,
   *          videoBits: number, onStall?: () => void, about?: object}} o about: what the gallery needs to know, see Take
   */
  constructor(o) {
    this.o = o;
    this.chunks = [];
    this.bytes = 0;
    this.started = 0;
    this.error = null;
    this.stalled = false; // no data for STALL_MS
    this._stopP = null;
    this._alive = new Set(); // called for every piece: a sign of progress for time limits
  }

  start() {
    const { videoTrack, audioTrack, mime, videoBits } = this.o;
    const tracks = [videoTrack];
    if (audioTrack) tracks.push(audioTrack);
    const stream = new MediaStream(tracks);
    const opts = { videoBitsPerSecond: videoBits };
    if (audioTrack) opts.audioBitsPerSecond = 128000;
    if (mime) opts.mimeType = mime;
    let rec;
    try {
      rec = new MediaRecorder(stream, opts);
    } catch (e) {
      log('MediaRecorder with options failed, retrying plain', e);
      rec = new MediaRecorder(stream);
    }
    this.rec = rec;
    this.take = new Take(this.o.about);
    this._done = new Promise((resolve) => {
      rec.onstop = () => resolve();
    });
    rec.ondataavailable = (e) => this.piece(e.data);
    rec.onerror = (e) => {
      this.error = (e && e.error) || new Error('Recording failed');
      log('recorder error', this.error);
    };
    rec.start(1000);
    this.started = performance.now();
    if (this.o.onStall) {
      // iOS writes its first piece of the file about two seconds in (it waits for a one-second
      // segment that ends on a keyframe), so "nothing yet" only means trouble well after that.
      this._stallTimer = setTimeout(() => {
        if (!this.rec || this.rec.state !== 'recording' || this.bytes) return;
        this.stalled = true;
        this.o.onStall();
      }, STALL_MS);
    }
    return this;
  }

  /** Every piece of the file arrives here: one a second while recording, the last ones after stop(). In order, they are the file. */
  piece(blob) {
    if (!blob || !blob.size) return;
    this.chunks.push(blob);
    this.bytes += blob.size;
    this.take.add(blob); // also to the disk, in case the page does not live to see the end
    for (const f of this._alive) f();
  }

  get active() {
    return !!(this.rec && this.rec.state !== 'inactive');
  }

  get seconds() {
    return this.started ? (performance.now() - this.started) / 1000 : 0;
  }

  /** Chromium MP4 only: could the video encoder still be working on its first frame? */
  _encoderLate(rec) {
    if (!isChromium || !/mp4/.test(rec.mimeType || this.o.mime || '') || rec.state !== 'recording') return false;
    return this.bytes < HEADER_MIN_BYTES && performance.now() < this.started + ENCODER_WARMUP_MS;
  }

  /** End the picture and sound now, but let a slow encoder deliver before the recorder is stopped. */
  async _encoderReady(rec) {
    const until = this.started + ENCODER_WARMUP_MS;
    try {
      rec.pause(); // nothing after this moment is recorded
    } catch (e) {
      log('recorder pause', e);
      return;
    }
    while (rec.state === 'paused' && this.bytes < HEADER_MIN_BYTES && performance.now() < until) await sleep(100);
  }

  /** While this is waited for, every piece that arrives calls alive(). */
  watched(promise, alive) {
    this._alive.add(alive);
    return promise.finally(() => this._alive.delete(alive));
  }

  /** Stop and return the file. Safe to call more than once. */
  stop() {
    if (this._stopP) return this._stopP;
    this._stopP = (async () => {
      clearTimeout(this._stallTimer);
      const duration = this.seconds;
      const rec = this.rec;
      if (rec && rec.state !== 'inactive') {
        if (this._encoderLate(rec)) await this._encoderReady(rec); // elsewhere stop() stays immediate
        try {
          if (rec.state !== 'inactive') rec.stop();
        } catch (e) {
          log('recorder stop', e);
        }
        // onstop normally fires right away; do not hang forever if the system killed the recorder.
        await patiently((alive) => this.watched(this._done, alive), 4000, 'Recorder').catch((e) => log('recorder stop', e));
      }
      const type = ((rec && rec.mimeType) || this.o.mime || 'video/mp4').split(';')[0] || 'video/mp4';
      const blob = new Blob(this.chunks, { type });
      this.chunks = [];
      return { blob, duration, mime: type, raw: true, take: this.take }; // raw: as the recorder wrote it (see tidy.js)
    })();
    return this._stopP;
  }
}

/** A canvas that is redrawn for every camera frame and exposed as a video track. */
export class CanvasFeed {
  /** @param {{video: HTMLVideoElement, width: number, height: number, fps?: number, mirror?: boolean, onLost?: () => void}} o */
  constructor(o) {
    this.o = o;
    this.painter = painter(o.video, even(o.width), even(o.height));
    this.canvas = this.painter.canvas;
    // Kept in the document (but invisible) so the browser keeps servicing it.
    this.canvas.className = 'offstage';
    document.body.appendChild(this.canvas);
    this.canvas.addEventListener('webglcontextlost', () => this.running && o.onLost && o.onLost());
    this.fps = this.painter.gpu ? o.fps || 30 : Math.min(30, o.fps || 30); // reading 60 pictures a second back is too much
    this.running = false;
    this.frames = 0;
  }

  start() {
    this.running = true;
    const paint = () => {
      if (this.running && this.painter.draw(this.o.video, this.o.mirror)) this.frames++;
    };
    // Paint one frame before capturing so the track starts with a picture.
    try {
      paint();
    } catch (e) {
      log('canvas feed first draw', e);
    }
    // Without a rate every painted picture is passed on. With one, a second clock runs beside the camera's and pictures fall through.
    this.stream = this.canvas.captureStream();
    this.track = this.stream.getVideoTracks()[0];
    this.loop = new FrameLoop(this.o.video, paint, { maxFps: this.painter.gpu ? 0 : this.fps, fallbackFps: this.fps }).start();
    return this.track;
  }

  stop() {
    this.running = false;
    if (this.loop) this.loop.stop();
    stopStream(this.stream);
    this.stream = null;
    this.track = null;
    this.canvas.remove();
    this.painter.free();
  }
}
