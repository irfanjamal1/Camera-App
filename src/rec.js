// Real-time video recording (MediaRecorder).
//
// Two sources:
//  * the camera track itself (rear camera: efficient, full resolution);
//  * a canvas we draw every frame into (front camera, Cinematic). Drawing fixes the picture's
//    orientation in pixels, which sidesteps the iOS bug where front-camera recordings made straight
//    from the track can come out sideways (WebKit bug 323550).

import { log, makeCanvas, even, sleep, FrameLoop } from './util.js';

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
    'video/mp4;codecs=avc1.640028' + a, // H.264 High: sharper than the Baseline default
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

/** Microphone track tuned for recording (no call-style processing). Resolves null if refused. */
export async function openMic() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
    return s;
  } catch (e) {
    log('mic', e);
    return null;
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

export class Recording {
  /**
   * @param {{videoTrack: MediaStreamTrack, audioTrack?: MediaStreamTrack|null, mime: string,
   *          videoBits: number, onStall?: () => void}} o
   */
  constructor(o) {
    this.o = o;
    this.chunks = [];
    this.bytes = 0;
    this.started = 0;
    this.error = null;
    this._stopP = null;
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
    this._done = new Promise((resolve) => {
      rec.onstop = () => resolve();
    });
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) {
        this.chunks.push(e.data);
        this.bytes += e.data.size;
      }
    };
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
        if (this.rec && this.rec.state === 'recording' && this.bytes === 0) this.o.onStall();
      }, STALL_MS);
    }
    return this;
  }

  get active() {
    return !!(this.rec && this.rec.state !== 'inactive');
  }

  get seconds() {
    return this.started ? (performance.now() - this.started) / 1000 : 0;
  }

  /** Stop and return the file. Safe to call more than once. */
  stop() {
    if (this._stopP) return this._stopP;
    this._stopP = (async () => {
      clearTimeout(this._stallTimer);
      const duration = this.seconds;
      const rec = this.rec;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch (e) {
          log('recorder stop', e);
        }
        // onstop normally fires right away; do not hang forever if the system killed the recorder.
        await Promise.race([this._done, sleep(4000)]);
      }
      const type = ((rec && rec.mimeType) || this.o.mime || 'video/mp4').split(';')[0] || 'video/mp4';
      const blob = new Blob(this.chunks, { type });
      this.chunks = [];
      return { blob, duration, mime: type };
    })();
    return this._stopP;
  }
}

/**
 * A canvas that is redrawn for every camera frame and exposed as a video track.
 * `draw(ctx, w, h)` paints the current frame.
 */
export class CanvasFeed {
  constructor({ video, width, height, fps = 30, draw, canvas = null }) {
    this.video = video;
    this.fps = fps;
    this.draw = draw;
    this.own = !canvas;
    this.canvas = canvas || makeCanvas(even(width), even(height));
    if (this.own) {
      // Kept in the document (but invisible) so the browser keeps servicing it.
      this.canvas.className = 'offstage';
      document.body.appendChild(this.canvas);
    }
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.running = false;
    this.frames = 0;
  }

  start() {
    this.running = true;
    const paint = () => {
      if (!this.running) return;
      this.draw(this.ctx, this.canvas.width, this.canvas.height);
      this.frames++;
    };
    // Paint one frame before capturing so the track starts with a picture.
    try {
      paint();
    } catch (e) {
      log('canvas feed first draw', e);
    }
    this.stream = this.canvas.captureStream(this.fps);
    this.track = this.stream.getVideoTracks()[0];
    this.loop = new FrameLoop(this.video, paint, { fallbackFps: this.fps }).start();
    return this.track;
  }

  stop() {
    this.running = false;
    if (this.loop) this.loop.stop();
    stopStream(this.stream);
    this.stream = null;
    this.track = null;
    if (this.own && this.canvas) {
      this.canvas.remove();
      this.canvas.width = this.canvas.height = 1;
    }
  }
}
