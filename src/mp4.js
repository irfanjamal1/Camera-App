// MP4 writer built on WebCodecs (hardware H.264 on iPhone) + mp4-muxer.
// Used where a recording is not real-time (time-lapse, slo-mo), so MediaRecorder cannot be used.

import { log } from './util.js';

let muxLib = null;
const loadMuxer = () => muxLib || (muxLib = import('mp4-muxer'));

export const webCodecsAvailable = () =>
  typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';

function candidates(width, height, fps) {
  const px = width * height;
  // Lowest H.264 level that covers the frame size / rate (keeps files playable everywhere).
  const level = px <= 921600 ? (fps > 30 ? '20' : '1f') : px <= 2088960 ? (fps > 30 ? '2a' : '28') : '33';
  const list = [
    { codec: 'avc1.6400' + level, mux: 'avc' }, // High
    { codec: 'avc1.4d00' + level, mux: 'avc' }, // Main
    { codec: 'avc1.42e0' + level, mux: 'avc' }, // Constrained Baseline
    { codec: 'avc1.640033', mux: 'avc' },
    { codec: 'avc1.42e01f', mux: 'avc' },
    { codec: 'vp09.00.40.08', mux: 'vp9' }, // browsers without an H.264 encoder
    { codec: 'vp8', mux: null },
  ];
  return list.filter((c) => c.mux);
}

async function pickConfig(width, height, fps, bitrate) {
  for (const c of candidates(width, height, fps)) {
    const cfg = { codec: c.codec, width, height, bitrate, framerate: fps };
    if (c.mux === 'avc') cfg.avc = { format: 'avc' };
    try {
      const r = await VideoEncoder.isConfigSupported(cfg);
      if (r && r.supported) return { cfg, mux: c.mux };
    } catch {
      /* try next */
    }
  }
  return null;
}

export class Mp4Encoder {
  /**
   * @param {{width: number, height: number, fps?: number, bitrate?: number}} o width/height must be even
   */
  static async create(o) {
    if (!webCodecsAvailable()) throw new Error('Video encoder not available in this browser');
    const fps = o.fps || 30;
    const bitrate = o.bitrate || Math.round(Math.min(40e6, Math.max(3e6, o.width * o.height * fps * 0.2)));
    const picked = await pickConfig(o.width, o.height, fps, bitrate);
    if (!picked) throw new Error('No supported video encoder for ' + o.width + 'x' + o.height);
    const { Muxer, ArrayBufferTarget } = await loadMuxer();
    const enc = new Mp4Encoder();
    enc.width = o.width;
    enc.height = o.height;
    enc.fps = fps;
    enc.codec = picked.cfg.codec;
    enc.frames = 0;
    enc.error = null;
    enc.muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: picked.mux, width: o.width, height: o.height, frameRate: fps },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });
    enc.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          enc.muxer.addVideoChunk(chunk, meta);
        } catch (e) {
          enc.error = enc.error || e;
        }
      },
      error: (e) => {
        log('VideoEncoder error', e);
        enc.error = enc.error || e;
      },
    });
    enc.encoder.configure(picked.cfg);
    log('mp4 encoder', picked.cfg.codec, o.width + 'x' + o.height, fps + 'fps', Math.round(bitrate / 1e6) + 'Mbps');
    return enc;
  }

  /** Frames waiting in the encoder; callers use this to shed load. */
  get backlog() {
    return this.encoder && this.encoder.state === 'configured' ? this.encoder.encodeQueueSize : 0;
  }

  /**
   * Encode one frame from a canvas.
   * @param {HTMLCanvasElement} canvas  @param {number} timestampUs presentation time in microseconds
   */
  add(canvas, timestampUs, key = false) {
    if (this.error) throw this.error;
    if (!this.encoder || this.encoder.state !== 'configured') throw new Error('Encoder closed');
    const frame = new VideoFrame(canvas, {
      timestamp: Math.round(timestampUs),
      duration: Math.round(1e6 / this.fps),
    });
    try {
      this.encoder.encode(frame, { keyFrame: key || this.frames % (this.fps * 2) === 0 });
    } finally {
      frame.close();
    }
    this.frames++;
  }

  /** Finish and return the MP4 as a Blob. */
  async finish() {
    if (!this.encoder) throw new Error('Encoder closed');
    try {
      if (this.encoder.state === 'configured') await this.encoder.flush();
      if (this.error) throw this.error;
      if (!this.frames) throw new Error('Nothing was recorded');
      this.muxer.finalize();
      const buffer = this.muxer.target.buffer;
      return new Blob([buffer], { type: 'video/mp4' });
    } finally {
      this.close();
    }
  }

  close() {
    try {
      if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
    } catch {
      /* ignore */
    }
    this.encoder = null;
    this.muxer = null;
  }
}
