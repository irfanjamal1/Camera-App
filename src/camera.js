// Camera stream management: opening the right camera, zoom (lens switching), torch, white balance.
//
// iOS notes (verified against WebKit's capture source for iOS 26):
//  * The virtual multi-lens camera is the one to have, but facingMode "environment" does not always give it
//    (see bestRear in request.js). Its zoom range starts at 0.5 (ultra-wide), 1.0 is the main lens, and iOS
//    switches to the telephoto lens on its own as zoom increases. So zoom presets double as lens buttons.
//  * Constraints are given in sensor (landscape) terms; iOS rotates frames to match how the UI is held.
//  * getSettings() can lag behind the picture, so layout always reads video.videoWidth/Height instead.
//  * Capabilities exposed: zoom, torch, whiteBalanceMode. Focus/exposure/ISO are not exposed to web pages.
//  * A running camera can change its size and frame rate; that is much quicker than opening it again.
//    Before iOS 18 WebKit then compared zoom and rate with its own notes instead of asking the camera, so the
//    wrong lens or rate could stay without a sign of it. There, and in other browsers, it is opened again.

import { Queue, clamp, log, nextFrame, sleep, withTimeout } from './util.js';
import { FULL, QUIET, bestRear, canRetune, constraints, isFrontRisk, keepRear, note, rearCamera, sizeConstraints, supported, watchFront } from './request.js';

// A camera setting that never answers must not hold up everything queued behind it.
const APPLY_MS = 3000;
// A running camera has this long to deliver pictures of the new size.
const RETUNE_MS = 2000;
// After this long without an answer to "may I have the camera" the app says so (see _ask).
const ASK_MS = 8000;
// An answer faster than this came without a question on the screen: nobody reads and taps that quickly.
const QUIET_MS = 1200;
// The list of the cameras has this long; without it the camera that is open stays.
const LIST_MS = 1500;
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

/** Wait for n pictures that were taken from now on (not long, should none come). */
function newPictures(video, n) {
  const since = performance.now();
  const seen = new Promise((resolve) => {
    if (!video.requestVideoFrameCallback) return;
    const next = () =>
      video.requestVideoFrameCallback((now, meta) => {
        if (meta && meta.captureTime < since) next(); // was already on its way
        else if (--n > 0) next();
        else resolve();
      });
    next();
  });
  return Promise.race([seen, sleep(75 * n)]);
}

const stopAll = (stream) => stream.getTracks().forEach((t) => t.stop());
const same = (a, b) => !!a && !!b && a.long === b.long && a.short === b.short;
const sizeOf = (w, h) => ({ long: Math.max(w || 0, h || 0), short: Math.min(w || 0, h || 0) }); // held upright or sideways
const which = (o) => (o.deviceId ? 'id ' + o.deviceId : o.facing);
const spec = (o) => ' ' + o.width + 'x' + o.height + '@' + o.fps;

export class Camera {
  /**
   * @param {HTMLVideoElement} video preview element
   * @param {{onLost?: () => void, onMute?: () => void, onUnmute?: () => void, onLate?: (e?: Error) => void, onZoom?: () => void}} hooks
   *        onLost: the system ended the stream; onMute/onUnmute: it was interrupted / came back;
   *        onLate: a request that had run out of time was answered after all (the next open() uses that camera), or refused;
   *        onZoom: the pictures have reached another zoom, or the camera refused it (then zoom is what it was)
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
    this.zoom = 1; // what the user wants; the pictures get there a little later
    this.gesture = false; // fingers are zooming
    this.torchOn = false;
    this.opening = false;
    this.gave = new Map(); // request -> what a newly opened camera made of it
    this._zoomWanted = null;
    this._zoomBusy = false;
    this._zoomSeen = 1; // zoom of the pictures that arrive now, as far as one can tell
    this._ahead = false;
    this._gen = 0;
    this._missed = 0; // changes of a running camera that failed in a row
  }

  get live() {
    return !!(this.track && this.track.readyState === 'live');
  }

  /** True while pictures arrive: it runs, nothing interrupts it, and the viewfinder has something to show. */
  get delivers() {
    return this.live && !this.track.muted && this.video.videoWidth > 0 && this.video.readyState >= 2;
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

  /**
   * How much larger than they are the viewfinder shows the camera's pictures: while fingers zoom, the camera
   * follows in steps, and this fills the gaps. Exactly 1 once the pictures have caught up. A photo taken in
   * between is cropped by the same factor. Zooming out cannot be anticipated, the picture has no more to show.
   */
  get lead() {
    return this._ahead && this.hwZoom ? Math.max(1, this.zoom / this._zoomSeen) : 1;
  }

  /** The pictures have another zoom than the wanted one: do not merge several of them now. */
  get zooming() {
    return this.hwZoom && this._zoomSeen !== this.zoom;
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

  /** Size and frame rate WebKit has on record. Only the size of the pictures proves that it is true. */
  _record() {
    try {
      const s = this.track.getSettings();
      return { ...sizeOf(s.width, s.height), fps: s.frameRate || 0 };
    } catch {
      return { ...sizeOf(0, 0), fps: 0 };
    }
  }

  /**
   * Bring the camera into the wanted state: change the running one, or open it (again).
   * @param {{facing: string, deviceId?: string, width: number, height: number, fps: number, zoom?: number, fresh?: boolean}} opts
   *        fresh: open it again even if it runs (it was interrupted or lost)
   */
  open(opts) {
    const gen = ++this._gen; // counted when asked for: a newer request makes this one obsolete
    this.queued = (this.queued || 0) + 1;
    return this.q
      .run(() => {
        if (gen !== this._gen) throw new Error('Superseded');
        return this._open(opts, gen);
      })
      .finally(() => {
        this.queued--;
      });
  }

  async _open(opts, gen) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('This browser does not allow camera access here (HTTPS is required).');
      e.name = 'NotSupportedError';
      throw e;
    }
    this.opening = true;
    try {
      this.changed = !opts.fresh && (await this._retune(opts, gen));
      if (this.changed) return this;
      this._stopTracks();
      this._zoomWanted = null;
      const attempts = [constraints(opts)];
      if (opts.deviceId) attempts.push(constraints({ ...opts, deviceId: '' }));
      attempts.push({ facingMode: { ideal: opts.facing } });
      attempts.push(true);
      const early = this._early(attempts[0]);

      let stream = null;
      let lastErr = null;
      let usedDevice = false;
      for (let i = 0; i < attempts.length; i++) {
        try {
          const got = await this._ask(attempts[i], gen, i === 0 ? early : null);
          usedDevice = !!(opts.deviceId && i === 0);
          stream = i === (opts.deviceId ? 1 : 0) ? await this._rightLens(got, opts, gen) : got;
          break;
        } catch (e) {
          lastErr = e;
          log('getUserMedia attempt', i, e);
          if (gen !== this._gen) throw new Error('Superseded');
          if (e && ['NotAllowedError', 'SecurityError', 'TimeoutError'].includes(e.name)) throw e;
        }
      }
      if (!stream) throw lastErr || new Error('No camera available');
      if (gen !== this._gen) {
        stopAll(stream);
        throw new Error('Superseded');
      }

      const track = stream.getVideoTracks()[0];
      this.stream = stream;
      this.track = track;
      this.req = { width: opts.width, height: opts.height, fps: opts.fps };
      this.usedDevice = usedDevice;
      this.which = usedDevice ? which(opts) : opts.facing;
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
      watchFront(this.front && isFrontRisk(opts));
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
      const { w, h } = this.frameSize();
      if (w) this.gave.set(this.which + spec(opts), { record: this._record(), picture: sizeOf(w, h) });

      // Restore zoom (lens) for this camera; usually it came with the request.
      const range = this.zoomRange;
      this.zoom = clamp(this._zoomWanted ?? opts.zoom ?? 1, range.min, range.max);
      this._zoomWanted = null;
      this._ahead = false;
      if (this.hwZoom && Math.abs(this.zoom - (settings.zoom || 1)) > 0.001) {
        try {
          await apply(track, { advanced: [{ zoom: this.zoom }] });
        } catch (e) {
          log('initial zoom', e);
          this.zoom = settings.zoom || 1;
        }
      }
      this._zoomSeen = this.zoom;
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

  /**
   * getUserMedia with a time limit, so that a camera that never answers does not block everything behind it.
   * But what takes so long may be somebody reading the permission question. So the request stays valid: a camera
   * that comes late is used after all, or let go if something else was asked for in the meantime.
   */
  _ask(video, gen, early) {
    const at = performance.now();
    const asked = early ? early.stream : navigator.mediaDevices.getUserMedia({ video, audio: false });
    return new Promise((resolve, reject) => {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        reject(Object.assign(new Error('The camera has not answered yet'), { name: 'TimeoutError' }));
      }, ASK_MS);
      const answered = (ms) => {
        clearTimeout(timer);
        if (!this._answered) note(QUIET, ms < QUIET_MS ? '1' : null); // only the first answer tells if iOS asks
        this._answered = true;
      };
      asked.then(
        (stream) => {
          answered((early && early.took) || performance.now() - at);
          if (!late) return resolve(stream);
          if (gen !== this._gen) return stopAll(stream);
          log('the camera answered late');
          this._spare = { key: JSON.stringify(video), stream: asked };
          this.hooks.onLate && this.hooks.onLate();
        },
        (e) => {
          answered(Infinity);
          if (!late) reject(e);
          else if (gen === this._gen && this.hooks.onLate) this.hooks.onLate(e);
        }
      );
    });
  }

  /**
   * "Automatic" is not always answered with the right rear camera. If there is a better one, open that instead. It is
   * looked for only on iOS (17 and later: before that cameras do not tell their zoom), and only until the answer is known.
   */
  async _rightLens(stream, opts, gen) {
    const can = supported();
    if (opts.facing !== 'environment' || !can.zoom || can.pan || this._noList) return stream;
    let id = '';
    let best = '';
    try {
      const track = stream.getVideoTracks()[0];
      const now = track.getSettings();
      if (now.facingMode !== 'environment' || !now.deviceId) return stream;
      if (now.deviceId === rearCamera()) {
        if (now.deviceId === this._trying) keepRear(now.deviceId); // it came late, but it came
        return stream;
      }
      id = now.deviceId;
      const { zoom, width, height } = track.getCapabilities();
      // With several lenses and the full photo size there is nothing better. Otherwise the list tells.
      if (zoom && zoom.min < 1 && width && height && width.max * height.max >= FULL) best = id;
      else {
        const list = await withTimeout(this.devices(), LIST_MS, 'List of cameras');
        best = bestRear(list, id);
        log('rear camera', { got: track.label, better: best && best !== id ? list.find((d) => d.deviceId === best).label : 'none' });
      }
    } catch (e) {
      log('list of cameras', e);
      this._noList = true; // do not wait for it with every opening
    }
    if (!best || gen !== this._gen) return stream;
    if (best === id) {
      keepRear(id);
      return stream;
    }
    // Written down only when it has started: a camera that hangs or fails must not be the first one of every start.
    this._trying = best;
    keepRear(best, '');
    stopAll(stream);
    try {
      stream = await this._ask(constraints({ ...opts, deviceId: '' }), gen);
    } catch (e) {
      if (gen !== this._gen) throw e;
      if (e && e.name === 'TimeoutError') keepRear(best, id);
      if (e && ['NotAllowedError', 'SecurityError', 'TimeoutError'].includes(e.name)) throw e;
      log('better rear camera', e);
      this._trying = '';
      keepRear(id, ''); // it may have been a call or another app: the next start tries again
      return this._ask(constraints({ ...opts, deviceId: '' }), gen);
    }
    // Asked for, but not given: do not try that with every start.
    keepRear(stream.getVideoTracks()[0].getSettings().deviceId || best);
    return stream;
  }

  /** A camera that was asked for before (by boot.js, or a request that ran out of time), if it is the wanted one. */
  _early(video) {
    const waiting = [this._spare, window.__early];
    this._spare = window.__early = null;
    let fits = null;
    for (const w of waiting) {
      if (!w) continue;
      if (!fits && w.key === JSON.stringify(video)) fits = w;
      else w.stream.then(stopAll, () => {});
    }
    return fits;
  }

  /**
   * Same camera, other size or frame rate: change the running stream. False: open the camera again.
   *
   * WebKit answers such a request with "done" even if it could not fulfil it, and before the pictures change.
   * So the record must name what was asked for (or what this camera made of the same request when it was
   * opened), and then pictures of that size have to arrive.
   */
  async _retune(opts, gen) {
    const track = this.track;
    if (!this.live || track.muted || this.which !== which(opts) || this._missed > 1 || !canRetune()) return false;
    const end = performance.now() + RETUNE_MS;
    try {
      this.req = { width: opts.width, height: opts.height, fps: opts.fps };
      watchFront(this.front && isFrontRisk(opts));
      await withTimeout(track.applyConstraints(sizeConstraints(opts)), RETUNE_MS, 'Changing the camera');
      const want = sizeOf(opts.width, opts.height);
      const known = this.gave.get(this.which + spec(opts)) || {};
      const record = this._record();
      if (!same(record, want) && !same(record, known.record)) return false; // opened again it may do better
      if (Math.abs(record.fps - opts.fps) > 1 && !(known.record && known.record.fps === record.fps)) return false;
      for (;;) {
        if (gen !== this._gen) throw new Error('Superseded');
        const picture = sizeOf(this.video.videoWidth, this.video.videoHeight);
        if (same(picture, record) || same(picture, want) || same(picture, known.picture)) break;
        if (performance.now() > end || !this.live) throw new Error('no picture of the new size');
        await nextFrame(this.video, 60);
      }
      this._missed = 0;
      return true;
    } catch (e) {
      if (e && e.message === 'Superseded') throw e;
      this._missed++; // twice in a row: this phone does not do it, so stop losing time with it
      log('changing the running camera', opts.width + 'x' + opts.height, e);
      return false;
    }
  }

  _stopTracks() {
    watchFront(false);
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
    watchFront(false); // now, not when its turn comes: the page may be about to go
    return this.q.run(() => {
      this._stopTracks();
      try {
        this.video.srcObject = null;
      } catch {
        /* ignore */
      }
    });
  }

  /**
   * Set zoom; with a multi-lens camera this is what switches lenses.
   * @param {boolean} gesture fingers are zooming: the viewfinder runs ahead of the camera (see lead) until
   *        endZoom(). Without it (a tap on a lens) the picture changes when the camera has changed.
   */
  setZoom(z, gesture = false) {
    const range = this.zoomRange;
    this.zoom = clamp(z, range.min, range.max);
    if (!this.hwZoom) return this.zoom; // software zoom: the renderer crops instead
    this._zoomWanted = this.zoom;
    this._ahead = gesture;
    this.gesture = gesture;
    if (!gesture) this.endZoom();
    if (!this._zoomBusy) this._pumpZoom();
    return this.zoom;
  }

  /** The fingers are gone: the last value goes to the camera without further delay. */
  endZoom() {
    this.gesture = false;
    if (this._zoomNow) this._zoomNow();
  }

  /** One request at a time, and always the newest value: fingers ask for more than the camera can do. */
  async _pumpZoom() {
    this._zoomBusy = true;
    try {
      while (this._zoomWanted != null) {
        const took = await this.q.run(() => this._zoomStep());
        // Before iOS 26 every step interrupts the pictures and takes its time. The slower the camera, the fewer
        // steps; the viewfinder fills the gaps.
        if (this.gesture) await Promise.race([sleep(Math.min(600, took * 3)), new Promise((r) => (this._zoomNow = r))]);
      }
    } finally {
      this._zoomBusy = false;
    }
  }

  async _zoomStep() {
    const z = this._zoomWanted;
    const track = this.track;
    this._zoomWanted = null;
    if (z == null || !this.live) return 0;
    const from = performance.now();
    try {
      await apply(track, { advanced: [{ zoom: z }] });
      // Confirmed before the pictures show it. Not waited for: the next step can already go out.
      newPictures(this.video, 2).then(() => this.track === track && this._zoomIs(z));
    } catch (e) {
      log('zoom', z, e);
      if (this._zoomWanted == null && this.track === track) {
        this.zoom = this._zoomSeen; // say what it really is
        this._zoomIs(this.zoom);
      }
    }
    return performance.now() - from;
  }

  _zoomIs(z) {
    this._zoomSeen = z;
    if (z === this.zoom) this._ahead = this.gesture;
    if (this.hooks.onZoom) this.hooks.onZoom();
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
   * WebKit keeps zoom and torch; they are set again only if they are not what they should be, because before
   * iOS 26 each of these calls interrupts the pictures.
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
        const now = track.getSettings();
        if (this.hwZoom && Math.abs((now.zoom || 1) - this.zoom) > 0.001) await apply(track, { advanced: [{ zoom: this.zoom }] });
        if (this.torchOn && !now.torch) await apply(track, { advanced: [{ torch: true }] });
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
}
