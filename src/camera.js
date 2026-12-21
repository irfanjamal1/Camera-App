// Camera stream management: opening the right camera, zoom (lens switching), torch, white balance.
//
// iOS notes (verified against WebKit's capture source for iOS 26):
//  * facingMode "environment" selects the virtual multi-lens camera when the phone has one. Its zoom
//    range starts at 0.5 (ultra-wide), 1.0 is the main lens, and iOS switches to the telephoto lens on
//    its own as zoom increases. So zoom presets double as lens buttons.
//  * Constraints are given in sensor (landscape) terms; iOS rotates frames to match how the UI is held.
//  * getSettings() can lag behind the picture, so layout always reads video.videoWidth/Height instead.
//  * Capabilities exposed: zoom, torch, whiteBalanceMode. Focus/exposure/ISO are not exposed to web pages.

import { Queue, clamp, log, sleep, withTimeout } from './util.js';

// A camera setting that never answers must not hold up everything queued behind it.
const APPLY_MS = 3000;
const apply = (track, constraints) => withTimeout(track.applyConstraints(constraints), APPLY_MS, 'Camera setting');

function waitForVideo(video, ms = 4000) {
  return new Promise((resolve) => {
    if (video.readyState >= 2 && video.videoWidth > 0) return resolve(true);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      video.removeEventListener('loadeddata', onData);
      video.removeEventListener('resize', onData);
      clearTimeout(timer);
      resolve(ok);
    };
    const onData = () => {
      if (video.videoWidth > 0) finish(true);
    };
    video.addEventListener('loadeddata', onData);
    video.addEventListener('resize', onData);
    const timer = setTimeout(() => finish(video.videoWidth > 0), ms);
  });
}

export class Camera {
  /**
   * @param {HTMLVideoElement} video preview element
   * @param {{onLost?: () => void, onMute?: () => void, onUnmute?: () => void}} hooks
   *        onLost: the system ended the stream; onMute/onUnmute: it was interrupted / came back
   */
  constructor(video, hooks = {}) {
    this.video = video;
    this.hooks = hooks;
    this.q = new Queue(); // every camera reconfiguration runs through this, strictly in order
    this.stream = null;
    this.track = null;
    this.caps = {};
    this.req = null; // last requested { width, height, fps }
    this.front = false;
    this.zoom = 1;
    this.torchOn = false;
    this.opening = false;
    this._zoomWanted = null;
    this._zoomBusy = false;
    this._gen = 0;
  }

  get live() {
    return !!(this.track && this.track.readyState === 'live');
  }

  /** True when the camera itself can zoom (always the case on iOS 17+). */
  get hwZoom() {
    const z = this.caps && this.caps.zoom;
    return !!(z && typeof z.max === 'number' && z.max > (z.min ?? 1));
  }

  get zoomRange() {
    if (this.hwZoom) return { min: this.caps.zoom.min ?? 1, max: this.caps.zoom.max };
    return { min: 1, max: 6 };
  }

  get hasTorch() {
    return !!(this.caps && this.caps.torch) && !this.front;
  }

  get canLockWb() {
    const m = this.caps && this.caps.whiteBalanceMode;
    return Array.isArray(m) && m.includes('manual') && m.includes('continuous');
  }

  frameSize() {
    return { w: this.video.videoWidth || 0, h: this.video.videoHeight || 0 };
  }

  /**
   * (Re)open the camera.
   * @param {{facing: string, deviceId?: string, width: number, height: number, fps: number, zoom?: number}} opts
   */
  open(opts) {
    return this.q.run(() => this._open(opts));
  }

  async _open(opts) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('This browser does not allow camera access here (HTTPS is required).');
      e.name = 'NotSupportedError';
      throw e;
    }
    this.opening = true;
    const gen = ++this._gen;
    try {
      this._stopTracks();
      const size = {
        width: { ideal: opts.width },
        height: { ideal: opts.height },
        frameRate: { ideal: opts.fps },
      };
      const attempts = [];
      if (opts.deviceId) attempts.push({ ...size, deviceId: { exact: opts.deviceId } });
      attempts.push({ ...size, facingMode: { ideal: opts.facing } });
      attempts.push({ facingMode: { ideal: opts.facing } });
      attempts.push(true);

      let stream = null;
      let lastErr = null;
      let usedDevice = false;
      for (let i = 0; i < attempts.length; i++) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: attempts[i], audio: false });
          usedDevice = !!(opts.deviceId && i === 0);
          break;
        } catch (e) {
          lastErr = e;
          log('getUserMedia attempt', i, e);
          if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e;
        }
      }
      if (!stream) throw lastErr || new Error('No camera available');
      if (gen !== this._gen) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('Superseded');
      }

      const track = stream.getVideoTracks()[0];
      this.stream = stream;
      this.track = track;
      this.req = { width: opts.width, height: opts.height, fps: opts.fps };
      this.usedDevice = usedDevice;
      try {
        this.caps = (track.getCapabilities && track.getCapabilities()) || {};
      } catch {
        this.caps = {};
      }
      let settings = {};
      try {
        settings = track.getSettings() || {};
      } catch {
        /* ignore */
      }
      this.front = settings.facingMode
        ? settings.facingMode === 'user'
        : !usedDevice && opts.facing === 'user';
      this.label = track.label || '';
      this.deviceId = settings.deviceId || '';
      this.torchOn = false;

      track.addEventListener('ended', () => {
        if (this.track === track) {
          log('track ended');
          this.hooks.onLost && this.hooks.onLost();
        }
      });
      // iOS mutes the stream while something else has the camera (a call, Siri, the system capture sheet).
      track.addEventListener('mute', () => {
        if (this.track === track) {
          log('track muted');
          this.hooks.onMute && this.hooks.onMute();
        }
      });
      track.addEventListener('unmute', () => {
        if (this.track === track) {
          log('track unmuted');
          this.hooks.onUnmute && this.hooks.onUnmute();
        }
      });

      const video = this.video;
      video.srcObject = stream;
      try {
        await withTimeout(video.play(), 2500, 'Preview start');
      } catch (e) {
        log('video.play', e);
      }
      await waitForVideo(video);

      // Restore zoom (lens) for this camera.
      const range = this.zoomRange;
      this.zoom = clamp(opts.zoom ?? 1, range.min, range.max);
      if (this.hwZoom && Math.abs(this.zoom - 1) > 0.001) {
        try {
          await apply(track, { advanced: [{ zoom: this.zoom }] });
        } catch (e) {
          log('initial zoom', e);
          this.zoom = 1;
        }
      }
      log('camera open', {
        label: this.label,
        front: this.front,
        frame: this.frameSize(),
        zoom: this.caps.zoom || null,
        torch: !!this.caps.torch,
      });
      return this;
    } finally {
      this.opening = false;
    }
  }

  _stopTracks() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      }
    }
    this.stream = null;
    this.track = null;
    this.torchOn = false;
  }

  /** Stop the camera (queued so it never races an open). */
  stop() {
    this._gen++;
    return this.q.run(() => {
      this._stopTracks();
      try {
        this.video.srcObject = null;
      } catch {
        /* ignore */
      }
    });
  }

  /** Set zoom; with a multi-lens camera this is what switches lenses. Coalesces rapid calls (pinch). */
  setZoom(z) {
    const range = this.zoomRange;
    this.zoom = clamp(z, range.min, range.max);
    if (!this.hwZoom) return this.zoom; // software zoom: the renderer crops instead
    this._zoomWanted = this.zoom;
    if (!this._zoomBusy) this._pumpZoom();
    return this.zoom;
  }

  async _pumpZoom() {
    this._zoomBusy = true;
    try {
      while (this._zoomWanted != null) {
        const z = this._zoomWanted;
        this._zoomWanted = null;
        await this.q.run(async () => {
          const track = this.track;
          if (!track || track.readyState !== 'live') return;
          try {
            await apply(track, { advanced: [{ zoom: z }] });
          } catch (e) {
            log('zoom', z, e);
          }
        });
      }
    } finally {
      this._zoomBusy = false;
    }
  }

  setTorch(on) {
    on = !!on;
    return this.q.run(async () => {
      const track = this.track;
      if (!track || track.readyState !== 'live' || !this.hasTorch) {
        this.torchOn = false;
        return false;
      }
      if (this.torchOn === on) return on;
      try {
        await apply(track, { advanced: [{ torch: on }] });
        this.torchOn = on;
      } catch (e) {
        log('torch', e);
        this.torchOn = false;
      }
      return this.torchOn;
    });
  }

  setWbLock(on) {
    return this.q.run(async () => {
      const track = this.track;
      if (!track || !this.canLockWb) return false;
      try {
        await apply(track, { advanced: [{ whiteBalanceMode: on ? 'manual' : 'continuous' }] });
        return true;
      } catch (e) {
        log('whiteBalance', e);
        return false;
      }
    });
  }

  /**
   * Change the capture frame rate. A low rate lets the sensor use a longer exposure (night mode).
   * Zoom and torch are re-applied because reconfiguring the camera can reset them.
   */
  setFrameRate(fps) {
    return this.q.run(async () => {
      const track = this.track;
      if (!track || track.readyState !== 'live' || !this.req) return false;
      try {
        await apply(track, {
          width: { ideal: this.req.width },
          height: { ideal: this.req.height },
          frameRate: { ideal: fps },
        });
        if (this.hwZoom) await apply(track, { advanced: [{ zoom: this.zoom }] });
        if (this.torchOn) await apply(track, { advanced: [{ torch: true }] });
        return true;
      } catch (e) {
        log('frameRate', fps, e);
        return false;
      }
    });
  }

  /** Run something that must not overlap camera reconfiguration (e.g. a system still capture). */
  exclusive(fn) {
    return this.q.run(fn);
  }

  async devices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter((d) => d.kind === 'videoinput' && d.deviceId);
    } catch {
      return [];
    }
  }

  measuredFps(ms = 700) {
    const video = this.video;
    if (!video.requestVideoFrameCallback) return Promise.resolve(0);
    return new Promise((resolve) => {
      let n = 0;
      let first = 0;
      let last = 0;
      let stop = false;
      const tick = (now) => {
        if (stop) return;
        if (!first) first = now;
        last = now;
        n++;
        video.requestVideoFrameCallback(tick);
      };
      video.requestVideoFrameCallback(tick);
      sleep(ms).then(() => {
        stop = true;
        resolve(n > 1 && last > first ? ((n - 1) * 1000) / (last - first) : 0);
      });
    });
  }
}
