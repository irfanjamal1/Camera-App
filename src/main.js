// Camera app: UI wiring and capture orchestration.

import { $, el, clamp, sleep, log, errText, fmtTime, nextFrame, FrameLoop, freeCanvas, canvasToBlob, makeCanvas, withTimeout, frames, perf } from './util.js';
import { icon, toast, ask, initDialog, setBusy } from './dom.js';
import * as store from './store.js';
import * as rescue from './rescue.js';
import * as settings from './settings.js';
import { MODES, MODE_LABEL } from './settings.js';
import { Camera } from './camera.js';
import { streamSpec as specFor } from './request.js';
import { Freeze } from './freeze.js';
import { aspectValue, cropRect, cropPixels, grab, FILTERS, cssFilter, filterMatrix, applyMatrix, makeThumb, meanLuma, graySquare, isIdentity } from './frame.js';
import { Engine } from './engine.js';
import photoWorker from 'worker:./photo/worker.js';
import { jpegSize, withExif } from './photo/exif.js';
import { Recording, CanvasFeed, Mic, pickMime, videoBitrate, stopStream, recorderAvailable } from './rec.js';
import { webCodecsAvailable, warmEncoder } from './mp4.js';
import { Lapse, SloMo, fitDims } from './lapse.js';
import { gpuPaints } from './paint.js';
import { patiently } from './codec.js';
import { tidied } from './tidy.js';
import { portraitStill, segmentationSupported } from './seg.js';
import { Portraits } from './subject/index.js';
import { SubjectTap } from './subject/tap.js';
import { Pano } from './pano.js';
import { captureNight } from './night.js';
import { Lookout, qrLabel, safeLink } from './qr.js';
import qrWorker from 'worker:./qr-worker.js';
import { NightOffer } from './dark.js';
import { Level } from './level.js';
import { systemStill, orient, systemStillSupported } from './sysstill.js';
import { initGallery, openGallery, galleryOpen, galleryChanged } from './gallery.js';
import { initSettings, openSettings, settingsOpen } from './settingsui.js';
import { StallWatch } from './health.js';
import { initEnhance, enhancing } from './enhanceui.js';

// ---------------------------------------------------------------------------------------------
// State

const video = $('v');
const finder = $('finder');
let fx = $('fx'); // live/view.js puts a new canvas in its place when this one cannot be drawn on any more
const state = settings.load();
// The last picture, shown while the camera switches: of the live effect while one is on the screen, else of the camera.
const frozen = new Freeze($('freeze'), video, () => (fxRun && !fx.hidden && !fxRun.view.engine.lost ? fxRun.view : null));
const camera = new Camera(video, {
  onLost: () => onCameraLost(),
  onMute: () => {
    if (!document.hidden) mutedAt = performance.now();
    if (!hurry()) reviveCamera(3000);
  },
  onUnmute: () => cameraBack(),
  onLate: (e) => (e ? showStart(e) : openCamera(true)),
  onZoom: () => zoomArrived(),
});
const engine = new Engine({ log, url: photoWorker, build: document.body.dataset.rev || '', onLost: graphicsLost });
const portraits = new Portraits({ log, build: document.body.dataset.rev || '', onChange: () => subjectTap.sync(), onLost: graphicsLost });
document.addEventListener('webglcontextlost', graphicsLost, true); // of the live effect

let shot = null; // the last photo, while the engine still collects frames for it
let busy = false; // a frame is being acquired, or a recorder is starting (never: "being saved")
let session = null; // an ongoing recording-like capture: { kind, stop(), tick?() }
let counting = null; // active self-timer countdown
let burstOn = false;
let fxRun = null; // live portrait / cinematic renderer
let fxToken = 0;
let trayId = null;
let hudTimer = 0;
let wake = null;
let started = false;
let levelArmed = false;
let nativeOpen = false; // the iOS capture sheet (System mode) is on screen and owns the camera
let reviveTimer = 0;
let reviveTries = 0;
let mutedAt = -Infinity; // when the camera was interrupted last, with the app on the screen
let lostAt = -Infinity; // when a graphics context was lost last
let hurriedAt = -Infinity; // see hurry()
let backAt = -Infinity; // when the app came back to the screen last

const PHOTO_FAMILY = ['photo', 'portrait', 'night'];
const VIDEO_KIND = ['video', 'cinematic', 'slomo', 'lapse'];
const F_STOPS = ['16', '11', '8', '5.6', '4.5', '4', '2.8', '2.2', '1.8', '1.4'];
const ZOOM_PRESETS = [0.5, 1, 2, 3, 5];

const isVideoKind = (m = state.mode) => VIDEO_KIND.includes(m);
// The part of the zoom that has to be cropped here: all of it without a camera that zooms, and otherwise what
// that camera has not caught up with yet. Read it together with the frame it is meant for.
const softZoom = () => (camera.hwZoom ? camera.lead : camera.zoom);

function modeAvailable(m) {
  switch (m) {
    case 'video':
      return recorderAvailable();
    case 'cinematic':
      return recorderAvailable() && segmentationSupported() && typeof HTMLCanvasElement.prototype.captureStream === 'function';
    case 'portrait':
      return segmentationSupported();
    case 'slomo':
    case 'lapse':
      return webCodecsAvailable();
    default:
      return true;
  }
}

const streamSpec = () => specFor(state);

function persist() {
  settings.save(state);
}

// ---------------------------------------------------------------------------------------------
// Camera lifecycle

let opened = { facing: null, deviceId: null };

const WAITING = 'Waiting for the camera\u2026';
const RESTING = 'Paused to save battery. Tap to continue.';
const SETTLE_MS = 600; // a newly opened camera gets this long to find its exposure, see takeWaiting()
let openedAt = 0; // when that was; changing the size of a running camera does not count
let tapWaiting = 0; // time of a tap for a photo that came while the camera was still opening
let settling = null; // the camera (its track) whose exposure that tap is waiting for

/** @param {boolean} [hurried] nobody has to be told when it fails: another try follows */
async function openCamera(force = false, hurried = false) {
  use.resting = 0;
  const spec = streamSpec();
  const same =
    !force &&
    !camera.queued && // what is open now is about to be replaced
    camera.live &&
    camera.req &&
    camera.req.width === spec.width &&
    camera.req.height === spec.height &&
    camera.req.fps === spec.fps &&
    opened.facing === state.facing &&
    opened.deviceId === state.deviceId;
  if (!same) {
    frozen.hold();
    endShot();
    stopLoops();
    const t0 = performance.now();
    try {
      await camera.open({ facing: state.facing, deviceId: state.deviceId, ...spec, zoom: state.zoom, fresh: force });
      if (!camera.changed) openedAt = performance.now();
      perf('camera', { [camera.changed ? 'change' : 'open']: performance.now() - t0, asked: spec.width + 'x' + spec.height + '@' + spec.fps, got: video.videoWidth + 'x' + video.videoHeight });
    } catch (e) {
      if (e && e.message === 'Superseded') return false;
      log('open failed', e);
      if (hurried && !['NotAllowedError', 'SecurityError'].includes(e && e.name)) {
        reviveCamera(3000);
        return false;
      }
      dropTap();
      showStart(e);
      return false;
    }
    if (state.deviceId && !camera.usedDevice) {
      state.deviceId = '';
      toast('That lens is not available; using automatic');
    }
    // A lens picked by name decides which way we face, so the flip button always flips.
    if (camera.usedDevice) state.facing = camera.front ? 'user' : 'environment';
    opened = { facing: state.facing, deviceId: state.deviceId };
    // It turned out to be the front camera, which has limits. After a flip in the meantime the right request is waiting already.
    if (streamSpec().width !== spec.width) return camera.queued ? false : openCamera();
    if (state.wbLock && camera.canLockWb) {
      // Right after the start the automatic has not found the colours yet, and those would be the ones to stay.
      const track = camera.track;
      setTimeout(() => state.wbLock && camera.track === track && camera.setWbLock(true), camera.changed ? 0 : 1200);
    }
  }
  hideStart();
  state.zoom = camera.zoom;
  persist();
  afterCameraReady();
  frozen.end();
  keepAwake();
  // Opened, but no picture (something else still holds the camera): look again shortly (less often each time).
  if (camera.delivers) cameraBack();
  else {
    showHint(WAITING);
    reviveCamera(Math.min(30000, 3000 * 2 ** Math.min(reviveTries, 4)));
  }
  if (performance.now() - tapWaiting > 4000) dropTap(); // nobody waits for that photo any more
  if (tapWaiting || (pressed && PHOTO_FAMILY.includes(state.mode))) takeWaiting(); // pressed: the finger is about to be lifted
  return true;
}

/**
 * Take the photo that was asked for too early. The first pictures of a newly opened camera can be too dark or too light, so it
 * waits until their brightness stays the same: 0.2 s when nothing changes, and never so long that the tap seems lost.
 */
async function takeWaiting() {
  const { track } = camera;
  const end = openedAt + SETTLE_MS;
  if (performance.now() < end) {
    settling = track;
    try {
      let last = meanLuma(video);
      for (let alike = 0; alike < 2 && performance.now() < end && settling === track && camera.track === track; ) {
        await sleep(80);
        await nextFrame(video, 50);
        const luma = meanLuma(video);
        alike = Math.abs(luma - last) < 0.5 + last * 0.04 ? alike + 1 : 0;
        last = luma;
      }
    } catch (e) {
      log('exposure', e);
    }
    if (settling !== track) return; // the tap was dropped, or it waits for another camera by now
    settling = null;
  }
  if (!tapWaiting || camera.queued) return; // being opened once more: it waits for that
  dropTap();
  if (!capturing()) onShutter();
}

/** The waiting tap is done with, or the user wants something else by now. */
function dropTap() {
  document.body.classList.remove('tapped');
  tapWaiting = 0;
  settling = null;
}

function afterCameraReady() {
  // A choice the current camera cannot deliver (e.g. 60 fps on the front camera) is replaced by what it can,
  // so the controls always show what is really being recorded. 4K is only left out for as long as the front camera is on.
  const resOpts = videoResOptions();
  if (!camera.front && !resOpts.includes(state.videoRes)) state.videoRes = resOpts[resOpts.length - 1];
  if (!videoFpsOptions().includes(state.videoFps)) state.videoFps = 30;
  layout();
  applyPreview();
  renderTop();
  renderZoom();
  updateInfo();
  startLoops();
  if (isVideoKind() && state.torch && camera.hasTorch) camera.setTorch(true);
  engine.colour(video);
}

async function onCameraLost() {
  // iOS took the camera (phone call, another app, system camera sheet). Keep whatever was being
  // recorded, then reopen when we are visible.
  if (counting) counting.cancel();
  burstOn = false;
  stopSession();
  // While hidden, or while the system capture sheet has the camera, reopening waits for the return.
  if (document.hidden || nativeOpen) return;
  setTimeout(() => {
    if (!document.hidden && !nativeOpen && !camera.live && !camera.opening) openCamera(true);
  }, 400);
}

/** Pictures arrive (again). */
function cameraBack() {
  reviveTries = 0;
  if ([WAITING, RESTING].includes($('hint').textContent)) showHint('');
}

/**
 * Make sure the camera is really delivering pictures when the viewfinder is on screen. iOS can leave
 * a stream muted or ended after an interruption (a call, Siri, the system capture sheet).
 * @param {boolean} [hurried] see hurry()
 */
function reviveCamera(delay = 0, hurried = false) {
  clearTimeout(reviveTimer);
  reviveTimer = setTimeout(() => {
    if (document.hidden || !started || camera.opening || nativeOpen || use.resting) return;
    if (!$('start').hidden) return; // waiting for the user on the permission screen
    const t = camera.track;
    if (camera.delivers) return cameraBack();
    if (busy || session || (!hurried && (galleryOpen() || settingsOpen()))) {
      reviveCamera(1500); // not now: never pull the camera out from under a capture
      return;
    }
    if (!hurried) reviveTries++;
    log('reviving camera', { try: reviveTries, state: t ? t.readyState : 'none', muted: !!(t && t.muted) });
    openCamera(true, hurried); // checks again by itself if the new stream is still interrupted
  }, delay);
}

const TOGETHER_MS = 3000;
const HURRY_AGAIN_MS = 30000;

/**
 * On iOS the camera, every canvas and WebGL live in one process. When iOS ends it, for its memory say, the camera is
 * interrupted and graphics contexts are lost at the same moment, and nobody else has the camera: it is opened again at
 * once, but only once. A call or another app interrupts the camera alone, and that may take a while.
 * @returns {boolean} the camera is being opened again
 */
function hurry() {
  const now = performance.now();
  const { track } = camera;
  if (!track || !track.muted || document.hidden || nativeOpen || now - lostAt > TOGETHER_MS || now - hurriedAt < HURRY_AGAIN_MS) return false;
  hurriedAt = now;
  log('the camera went down together with the graphics');
  reviveCamera(250, true); // it may come back by itself
  return true;
}

function graphicsLost() {
  // Usual in the background, and what was lost there is reported when the app is back.
  if (document.hidden || performance.now() - backAt < TOGETHER_MS) return;
  lostAt = performance.now();
  hurry();
}

function showStart(e) {
  const name = e && e.name;
  let msg;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    msg = 'Camera access is blocked. Allow the camera for this site (iOS Settings, or the "aA" menu in Safari), then tap the button.';
  } else if (name === 'TimeoutError') {
    // Also behind the permission question of iOS, for somebody who takes their time with it.
    msg = 'The camera has not answered yet. If iOS is asking for access, tap Allow. Otherwise tap the button to try again.';
  } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    msg = 'No camera was found on this device.';
  } else if (name === 'NotReadableError' || name === 'AbortError') {
    msg = 'The camera is busy in another app. Close it there and try again.';
  } else if (name === 'NotSupportedError') {
    msg = errText(e);
  } else {
    msg = 'Could not start the camera: ' + errText(e);
  }
  $('startmsg').textContent = msg;
  $('start').hidden = false;
  frozen.release();
}

function hideStart() {
  $('start').hidden = true;
}

// ---------------------------------------------------------------------------------------------
// Battery and heat. The running camera and a screen that never locks cost the most, so both are there only while
// somebody can need them. The times are long enough not to be met in normal use.

const AWAKE_MS = 2 * 60000; // without a touch for so long, the phone may lock itself again, as set in iOS
const IDLE_MS = 5 * 60000; // without a touch for so long, the camera rests (phones that never lock, or lock late)
// A sheet has covered the viewfinder for so long. Looking at the last photo takes less, and opening the camera again
// takes about half a second. The settings get more time: their Diagnostics describe the running camera.
const COVERED_MS = 20000;
const SETTINGS_MS = 60000;
// iOS asks for permission again when the camera has been off for a minute, unless a finished tap opens it (then ten
// minutes; WebKit's InactiveMediaCaptureStreamReprompt settings).
const FREELY_MS = 50000;

const use = {
  touched: performance.now(), // last sign of somebody using the app
  covered: 0, // since when a sheet has been open, 0 = none is
  resting: 0, // since when the camera has been off because nobody needs it, 0 = it is not
};
const sheetOpen = () => galleryOpen() || settingsOpen();
const capturing = () => !!(busy || session || counting || nativeOpen);

/** Looked at every few seconds, and whenever a sheet closes. */
function checkUse() {
  const now = performance.now();
  if (capturing()) use.touched = now;
  use.covered = sheetOpen() ? use.covered || now : 0;
  if (document.hidden || !started) return;
  keepAwake();
  const unused = now - use.touched > IDLE_MS || (use.covered && now - use.covered > (settingsOpen() ? SETTINGS_MS : COVERED_MS));
  if (!unused) {
    if (use.resting && now - use.resting < FREELY_MS) openCamera(true);
    else if (use.resting && !use.covered && $('hint').hidden) showHint(RESTING); // it takes a tap now, see onTouch()
  } else if (camera.live && !camera.queued && !capturing()) {
    log('camera rests', { covered: !!use.covered });
    use.resting = now;
    endShot();
    frozen.hold(0); // no time limit: nobody sees it, or the hint says what it is
    stopLoops();
    if (!use.covered) showHint(RESTING);
    camera.stop();
  }
}
setInterval(checkUse, 5000);

/** Every touch counts. After a rest it starts the camera, if possible already when the finger comes down. */
function onTouch(e) {
  const now = (use.touched = performance.now());
  const returns = !sheetOpen() || !!(e.target.closest && e.target.closest('#galclose, #setclose'));
  if (use.resting && returns && (e.type === 'click' || now - use.resting < FREELY_MS)) openCamera(true);
  keepAwake();
}
for (const type of ['pointerdown', 'pointerup', 'click', 'keydown']) document.addEventListener(type, onTouch, true);

let askingWake = false;
/** Keep the screen on while the app is in use. Asked for with every touch until it is granted: a browser may refuse it without one. */
async function keepAwake() {
  const wanted = () => !document.hidden && (capturing() || enhancing() || performance.now() - use.touched < AWAKE_MS);
  if (!('wakeLock' in navigator) || askingWake) return;
  askingWake = true;
  try {
    if (wanted() && (!wake || wake.released)) wake = await navigator.wakeLock.request('screen');
    if (!wanted() && wake) {
      const lock = wake;
      wake = null;
      await lock.release();
    }
  } catch {
    /* not critical */
  } finally {
    askingWake = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Layout and preview

function finderAspect() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const portrait = vw && vh ? vh >= vw : innerHeight >= innerWidth;
  if (PHOTO_FAMILY.includes(state.mode) || state.mode === 'native') return aspectValue(state.aspect, portrait);
  if (vw && vh) return vw / vh;
  return portrait ? 9 / 16 : 16 / 9;
}

function layout() {
  const r = $('view').getBoundingClientRect();
  if (!r.width || !r.height) return;
  const ar = finderAspect();
  let w = r.width;
  let h = w / ar;
  if (h > r.height) {
    h = r.height;
    w = h * ar;
  }
  finder.style.width = Math.floor(w) + 'px';
  finder.style.height = Math.floor(h) + 'px';
  subjectTap.sync();
}

/** Preview transform (mirror for selfies, software zoom) and live colour filter. */
function applyPreview() {
  // A recording cannot be cropped, so there only the view runs ahead of a zooming camera.
  const z = PHOTO_FAMILY.includes(state.mode) ? softZoom() : camera.lead;
  const larger = z > 1.001 ? 'scale(' + z.toFixed(3) + ')' : '';
  const mirrorVideo = camera.front;
  video.style.transform = (mirrorVideo ? 'scaleX(-1) ' : '') + larger;
  video.style.filter = state.mode === 'photo' ? cssFilter(state.filter, state.ev) : 'none';
  // Cinematic bakes the mirror into the recording when "Mirror front camera" is on.
  const baked = state.mode === 'cinematic' && camera.front && state.mirrorFront;
  fx.style.transform = (camera.front && !baked ? 'scaleX(-1) ' : '') + (state.mode === 'cinematic' ? larger : ''); // portrait crops by itself
  $('gridlines').hidden = !state.grid;
  document.body.dataset.kind = isVideoKind() ? 'video' : 'photo';
  document.body.dataset.mode = state.mode;
  subjectTap.sync();
  portraits.use(state.mode === 'portrait');
}

function updateInfo() {
  const info = $('info');
  if (session || !camera.live) {
    info.hidden = true;
    return;
  }
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  let text = '';
  if (state.mode === 'video' && vw) {
    let fps = state.videoFps;
    try {
      const fr = camera.track.getSettings().frameRate;
      if (fr) fps = Math.round(fr);
    } catch {
      /* ignore */
    }
    const p = Math.min(vw, vh);
    text = (p >= 2160 ? '4K' : p + 'p') + ' \u00b7 ' + fps;
  } else if (state.mode === 'slomo') text = (state.slomo === 4 ? '\u00bc' : '\u00bd') + '\u00d7 speed';
  else if (state.mode === 'lapse') text = 'Frame every ' + state.lapseInterval / 1000 + 's';
  info.textContent = text;
  info.hidden = !text;
}

function showHint(text, ms = 0) {
  const h = $('hint');
  clearTimeout(showHint.t);
  if (!text) {
    h.hidden = true;
    return;
  }
  h.textContent = text;
  h.hidden = false;
  if (ms) showHint.t = setTimeout(() => (h.hidden = true), ms);
}

const MODE_HINT = {
  night: 'Hold still while it captures',
  pano: 'Tap the shutter, then move slowly sideways',
  slomo: 'Slow motion, no sound',
  native: 'Opens the iOS camera for full-quality capture',
};

// ---------------------------------------------------------------------------------------------
// Top bar controls

const ctls = {}; // id -> button. They are kept: one that is drawn anew under a finger loses the focus and VoiceOver's place

/**
 * @param {string} label what the button shows next to its icon
 * @param {{aria: string, say?: string, pressed?: boolean, tray?: boolean, on?: boolean, disabled?: boolean, duringSession?: boolean, tap: () => void}} opts
 *        aria: its name; say: the present setting in words (otherwise the label); pressed: an on/off switch; tray: opens the tray
 */
function ctl(id, label, iconName, opts) {
  let b = ctls[id];
  if (!b) {
    b = ctls[id] = el('button', { data: { id, name: opts.aria } }, iconName && icon(iconName), el('span'));
    b.addEventListener('click', () => b.tap());
  }
  b.tap = () => {
    if (session && !opts.duringSession) return;
    opts.tap();
  };
  b.className = 'ctl' + (opts.on ? ' on' : '') + (trayId === id ? ' open' : '');
  b.disabled = !!opts.disabled;
  b.lastChild.textContent = label;
  b.lastChild.hidden = !label;
  const setting = opts.say || label;
  if ('pressed' in opts) b.setAttribute('aria-pressed', String(!!opts.pressed));
  b.setAttribute('aria-label', opts.aria + (setting && !('pressed' in opts) ? ', ' + setting : ''));
  if (opts.tray) b.setAttribute('aria-expanded', String(trayId === id));
  return b;
}

function cycle(key, values) {
  const i = values.indexOf(state[key]);
  state[key] = values[(i + 1) % values.length];
  persist();
}

function renderTop() {
  const top = $('top');
  const m = state.mode;
  const items = [];

  if (m === 'photo' || m === 'portrait') {
    const can = camera.hasTorch || camera.front;
    items.push(
      ctl('flash', state.flash === 'off' ? 'Off' : state.flash === 'auto' ? 'Auto' : 'On', 'flash', {
        on: state.flash !== 'off' && can,
        disabled: !can,
        aria: 'Flash',
        tap: () => {
          cycle('flash', ['off', 'auto', 'on']);
          renderTop();
        },
      })
    );
  }
  if (isVideoKind(m)) {
    items.push(
      ctl('torch', state.torch && camera.hasTorch ? 'On' : 'Off', 'torch', {
        on: state.torch && camera.hasTorch,
        pressed: state.torch && camera.hasTorch,
        disabled: !camera.hasTorch,
        aria: 'Light',
        duringSession: true,
        tap: async () => {
          state.torch = !state.torch;
          await camera.setTorch(state.torch);
          state.torch = camera.torchOn;
          renderTop();
        },
      })
    );
  }
  if (PHOTO_FAMILY.includes(m)) {
    items.push(
      ctl('timer', state.timer ? state.timer + 's' : 'Off', 'timer', {
        on: !!state.timer,
        aria: 'Self-timer',
        say: state.timer ? state.timer + ' seconds' : '',
        tap: () => {
          cycle('timer', [0, 3, 5, 10]);
          renderTop();
        },
      }),
      ctl('aspect', state.aspect, 'aspect', {
        aria: 'Aspect ratio',
        tap: () => {
          cycle('aspect', ['4:3', '16:9', '1:1']);
          layout();
          renderTop();
        },
      })
    );
  }
  if (m === 'photo') {
    items.push(
      ctl('filter', state.filter === 'none' ? '' : FILTERS[state.filter].label, 'filter', {
        on: state.filter !== 'none',
        aria: 'Filter',
        say: state.filter === 'none' ? 'none' : '',
        tray: true,
        tap: () => toggleTray('filter'),
      }),
      ctl('ev', state.ev === 0 ? 'EV' : (state.ev > 0 ? '+' : '') + state.ev.toFixed(1), null, {
        on: state.ev !== 0,
        aria: 'Exposure',
        say: state.ev === 0 ? '0' : '',
        tray: true,
        tap: () => toggleTray('ev'),
      })
    );
  }
  if (m === 'portrait' || m === 'cinematic') {
    items.push(
      ctl('depth', '\u0192/' + F_STOPS[state.depth - 1], null, { aria: 'Background blur', tray: true, duringSession: true, tap: () => toggleTray('depth') })
    );
  }
  if (m === 'video') {
    const res = videoResOptions();
    const fps = videoFpsOptions();
    items.push(
      ctl('res', { 2160: '4K', 1080: 'HD' }[videoResNow()] || '720p', null, {
        aria: 'Resolution',
        tap: () => {
          cycle('videoRes', res);
          renderTop();
          openCamera();
        },
      }),
      ctl('fps', String(state.videoFps), null, {
        aria: 'Frames per second',
        tap: () => {
          cycle('videoFps', fps);
          renderTop();
          openCamera();
        },
      })
    );
  }
  if (m === 'slomo') {
    items.push(
      ctl('speed', state.slomo === 4 ? '\u00bc\u00d7' : '\u00bd\u00d7', null, {
        aria: 'Slow-motion speed',
        say: state.slomo === 4 ? 'a quarter' : 'half',
        tap: () => {
          cycle('slomo', [2, 4]);
          renderTop();
          updateInfo();
        },
      })
    );
  }
  if (m === 'lapse') {
    items.push(
      ctl('interval', state.lapseInterval / 1000 + 's', 'timer', {
        aria: 'Time-lapse interval',
        say: state.lapseInterval / 1000 + ' seconds',
        tap: () => {
          cycle('lapseInterval', [500, 1000, 2000, 5000]);
          renderTop();
          updateInfo();
        },
      })
    );
  }
  if (m === 'native') {
    items.push(
      ctl('kind', state.nativeKind === 'video' ? 'Video' : 'Photo', null, {
        aria: 'System camera capture type',
        tap: () => {
          cycle('nativeKind', ['photo', 'video']);
          renderTop();
        },
      })
    );
  }
  items.push(
    ctl('settings', '', 'settings', {
      aria: 'Settings',
      tap: () => {
        if (busy || counting) return;
        closeTray();
        stopLoops();
        openSettings();
      },
    })
  );
  if (items.length !== top.children.length || items.some((n, i) => n !== top.children[i])) top.replaceChildren(...items);
}

/** The resolution of a film made now: the front camera has Full HD at most, see streamSpec(). The setting stays for the other one. */
const videoResNow = () => (camera.front && state.videoRes === '2160' ? '1080' : state.videoRes);

function videoResOptions() {
  const c = camera.caps || {};
  const mw = Math.max((c.width && c.width.max) || 0, (c.height && c.height.max) || 0);
  const mh = Math.min((c.width && c.width.max) || 0, (c.height && c.height.max) || 0);
  const out = ['720'];
  if (!mw || mw >= 1920) out.push('1080');
  if (mw >= 3840 && mh >= 2160 && !camera.front) out.push('2160'); // the front camera: see streamSpec()
  return out;
}

function videoFpsOptions() {
  const max = (camera.caps && camera.caps.frameRate && camera.caps.frameRate.max) || 30;
  const out = [24, 30];
  if (max >= 59) out.push(60);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tray (filter picker, exposure and depth sliders)

function closeTray() {
  trayId = null;
  $('tray').hidden = true;
  $('tray').textContent = '';
  document.querySelectorAll('.ctl.open').forEach((n) => {
    n.classList.remove('open');
    n.setAttribute('aria-expanded', 'false');
  });
}

function toggleTray(id) {
  if (trayId === id) {
    closeTray();
    return;
  }
  closeTray();
  trayId = id;
  const tray = $('tray');
  if (id === 'filter') {
    const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filter' });
    for (const [key, f] of Object.entries(FILTERS)) {
      const c = el('button', { class: 'chip' + (state.filter === key ? ' on' : ''), text: f.label, 'aria-pressed': String(state.filter === key) });
      c.addEventListener('click', () => {
        state.filter = key;
        persist();
        chips.querySelectorAll('.chip').forEach((n) => {
          n.classList.toggle('on', n === c);
          n.setAttribute('aria-pressed', String(n === c));
        });
        applyPreview();
        renderTop();
      });
      chips.append(c);
    }
    tray.append(chips);
  } else if (id === 'ev') {
    const label = el('span', { class: 'traylabel' });
    const range = el('input', { type: 'range', min: '-2', max: '2', step: '0.1', 'aria-label': 'Exposure' });
    range.value = String(state.ev);
    const show = () => {
      const now = (state.ev > 0 ? '+' : '') + state.ev.toFixed(1);
      label.textContent = 'Exposure ' + now;
      range.setAttribute('aria-valuetext', now);
    };
    range.addEventListener('input', () => {
      state.ev = Math.round(Number(range.value) * 10) / 10;
      persist();
      show();
      applyPreview();
    });
    range.addEventListener('change', renderTopKeepTray);
    const reset = el('button', { class: 'chip', text: 'Reset' });
    reset.addEventListener('click', () => {
      state.ev = 0;
      range.value = '0';
      persist();
      show();
      applyPreview();
      renderTopKeepTray();
    });
    show();
    tray.append(label, range, reset);
  } else if (id === 'depth') {
    const label = el('span', { class: 'traylabel' });
    const range = el('input', { type: 'range', min: '1', max: '10', step: '1', 'aria-label': 'Background blur' });
    range.value = String(state.depth);
    const show = () => {
      const now = '\u0192/' + F_STOPS[state.depth - 1];
      label.textContent = 'Background blur ' + now;
      range.setAttribute('aria-valuetext', now);
    };
    range.addEventListener('input', () => {
      state.depth = clamp(Math.round(Number(range.value)), 1, 10);
      persist();
      show();
    });
    range.addEventListener('change', renderTopKeepTray);
    show();
    tray.append(label, range);
  }
  tray.hidden = false;
  renderTopKeepTray();
}

function renderTopKeepTray() {
  renderTop();
}

// ---------------------------------------------------------------------------------------------
// Zoom / lenses

function zoomUsable() {
  if (!camera.live) return false;
  if (session && session.kind === 'pano') return false; // changing lens mid-sweep would break the stitch
  return camera.hwZoom || PHOTO_FAMILY.includes(state.mode);
}

function zoomLabel(z) {
  const v = Math.round(z * 10) / 10;
  return (v < 1 ? String(v).replace(/^0/, '') : String(v)) + '\u00d7';
}

let zoomSliderOpen = false;

function renderZoom() {
  const box = $('zoom');
  const focused = box.contains(document.activeElement) && (document.activeElement.type === 'range' ? 'input' : '.zchip.on');
  box.textContent = '';
  if (!zoomUsable() || state.mode === 'native') return;
  const { min, max } = camera.zoomRange;
  const presets = ZOOM_PRESETS.filter((p) => p >= min - 0.01 && p <= max + 0.01);
  if (!presets.includes(1) && min <= 1 && max >= 1) presets.push(1);
  presets.sort((a, b) => a - b);
  // The chip at or below the current zoom is "active" and shows the live value.
  let active = presets[0];
  for (const p of presets) if (camera.zoom >= p - 0.01) active = p;
  const chips = el('div', { class: 'zoomchips', role: 'group', 'aria-label': 'Zoom and lens' });
  for (const p of presets) {
    const on = p === active;
    const b = el('button', { class: 'zchip' + (on ? ' on' : ''), text: on ? zoomLabel(camera.zoom) : zoomLabel(p).replace('\u00d7', ''), 'aria-label': 'Zoom ' + p + 'x', 'aria-pressed': String(on) });
    b.addEventListener('click', () => {
      if (on && Math.abs(camera.zoom - p) < 0.02) {
        zoomSliderOpen = !zoomSliderOpen;
        renderZoom();
        return;
      }
      setZoom(p);
    });
    chips.append(b);
  }
  box.append(chips);
  if (zoomSliderOpen && max > min) {
    const range = el('input', { type: 'range', min: '0', max: '1000', step: '1', 'aria-label': 'Zoom' });
    const toPos = (z) => Math.round((Math.log(z / min) / Math.log(max / min)) * 1000);
    const toZoom = (v) => min * Math.pow(max / min, v / 1000);
    const say = (z) => range.setAttribute('aria-valuetext', zoomLabel(z));
    range.addEventListener('input', () => say(toZoom(Number(range.value))));
    say(camera.zoom);
    range.value = String(toPos(camera.zoom));
    range.addEventListener('input', () => setZoom(toZoom(Number(range.value)), true));
    range.addEventListener('change', endZoom);
    box.append(range);
  }
  if (focused) (box.querySelector(focused) || box.querySelector('.zchip.on')).focus({ preventScroll: true }); // they were drawn anew
}

/** gesture: fingers are on the slider or pinching; endZoom() follows. */
function setZoom(z, gesture = false) {
  if (!zoomUsable()) return;
  endShot();
  state.zoom = camera.setZoom(z, gesture);
  applyPreview();
  if (gesture) labelZoom();
  else {
    persist();
    renderZoom();
  }
}

function endZoom() {
  camera.endZoom();
  persist();
  renderZoom();
}

function labelZoom() {
  const on = document.querySelector('.zchip.on');
  if (on) on.textContent = zoomLabel(camera.zoom);
}

/** The pictures have the new zoom, or the camera refused it. */
function zoomArrived() {
  applyPreview();
  if (state.zoom === camera.zoom) return;
  state.zoom = camera.zoom;
  if (camera.gesture) labelZoom(); // drawn anew it would slip away from under the finger
  else endZoom();
}

// Pinch to zoom on the viewfinder.
const pointers = new Map();
let pinch = null;
function pinchDist() {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a.x - b.x, a.y - b.y);
}
finder.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2 && zoomUsable()) pinch = { d: pinchDist(), z: camera.zoom };
});
finder.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size === 2) {
    const d = pinchDist();
    if (pinch.d > 8) setZoom(pinch.z * (d / pinch.d), true);
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2 && pinch) {
    pinch = null;
    endZoom();
  }
}
finder.addEventListener('pointerup', endPointer);
finder.addEventListener('pointercancel', endPointer);
finder.addEventListener('pointerleave', endPointer);
finder.addEventListener('click', (e) => {
  if (trayId) {
    if (!$('tray').contains(e.target)) closeTray();
  } else if (subjectTap.click(e) === 'set') showHint('This stays sharp. Tap the ring to undo', 2500);
});

// Portrait: what the user tapped stays sharp, in the preview too. Forgotten with another mode, camera or way of
// holding the phone.
const subjectTap = new SubjectTap(
  finder,
  () => {
    if (state.mode !== 'portrait' || !portraits.able) return null;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return undefined;
    const r = cropRect(vw, vh, aspectValue(state.aspect, vh > vw), camera.zoom);
    return { key: [state.facing, state.deviceId, vw > vh].join(), w: r.sw / vw, h: r.sh / vh, mirrored: camera.front };
  },
  (spot) => fxFollow(spot ? portraits.maskSource(() => subjectTap.at()) : null)
);

// ---------------------------------------------------------------------------------------------
// Modes

function renderModes() {
  const nav = $('modes');
  nav.textContent = '';
  for (const m of MODES) {
    if (!modeAvailable(m)) continue;
    const b = el('button', { class: 'mode', data: { mode: m } }, icon(m), el('span', { text: MODE_LABEL[m] }));
    b.addEventListener('click', () => setMode(m));
    nav.append(b);
  }
  markMode();
  centerMode(false);
}

function markMode() {
  for (const n of $('modes').children) {
    const on = n.dataset.mode === state.mode;
    n.classList.toggle('on', on);
    n.setAttribute('aria-pressed', String(on));
  }
}

function centerMode(smooth = true) {
  const on = $('modes').querySelector('.mode.on');
  if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
}

async function setMode(m) {
  if (m === state.mode || session || busy || counting) return;
  if (!modeAvailable(m)) return;
  endShot();
  dropTap(); // it was meant for the other mode
  frozen.hold(); // before anything below changes how the picture looks
  closeTray();
  zoomSliderOpen = false;
  if (isVideoKind(state.mode) && !isVideoKind(m)) camera.setTorch(false); // also when it is only just being switched on
  state.mode = m;
  persist();
  markMode();
  centerMode();
  stopLoops();
  applyPreview();
  renderTop();
  renderZoom();
  showHint(MODE_HINT[m] || '', 3500);
  // It takes a moment as well, and many tap the shutter right after this. But iOS answers one request after the other: the first
  // time, when it asks for permission, the camera comes first (startLoops).
  if (mic.allowed) prepareSound();
  await openCamera();
}

// ---------------------------------------------------------------------------------------------
// Background loops that depend on the mode (QR scanning, live portrait rendering)

const lookout = new Lookout(video, {
  url: qrWorker,
  onCode: onQr,
  onLight,
  codes: () => state.qr,
  idle: () => !busy && !session && !counting && darkroom.pending === 0, // never compete with a capture
});
let qrText = null;

function onQr(text) {
  qrText = text;
  const box = $('qr');
  if (!text || state.mode !== 'photo') {
    box.hidden = true;
    return;
  }
  const { host, rest, text: plain } = qrLabel(text);
  $('qrtext').replaceChildren(host ? el('b', { text: host }) : '', el('span', { text: host ? rest : plain }));
  $('qropen').hidden = !host;
  if (host) $('qropen').setAttribute('aria-label', 'Open ' + host);
  box.hidden = false;
}

$('qropen').addEventListener('click', () => {
  const link = safeLink(qrText || '');
  if (!link) return;
  const a = el('a', { href: link.href, target: '_blank', rel: 'noopener noreferrer' });
  document.body.append(a);
  a.click();
  a.remove();
});
$('qrcopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(qrText || '');
    toast('Copied');
  } catch {
    toast('Could not copy');
  }
});

// One quiet suggestion: Night, when it stays dark in Photo mode (see dark.js).
const nightOffer = new NightOffer((on) => ($('offer').hidden = !on));
$('offer').prepend(icon('night'));
$('offer').addEventListener('click', () => setMode('night'));

function onLight(luma) {
  if (state.flash === 'off') nightOffer.see(luma, performance.now());
  else nightOffer.stop(performance.now()); // the flash is the answer to the dark already
}

function startLoops() {
  if (galleryOpen() || settingsOpen()) return; // nothing to drive while a sheet covers the viewfinder
  level.rest(false);
  if (state.mode === 'photo' && !camera.front && camera.live) lookout.start();
  else stopLookout();
  if ((state.mode === 'portrait' || state.mode === 'cinematic') && camera.live) startFx();
  else stopFx();
  prepareRecording();
}

function stopLookout() {
  lookout.stop();
  nightOffer.stop(performance.now());
}

function stopLoops() {
  stopLookout();
  stopFx();
  level.rest(true);
  levelEl.hidden = true; // it would stand still
  mic.close(document.hidden ? 0 : 1200); // a new resolution or the other camera wants it back in a moment
}

/** Frames per second the live effect may use, given how long one frame takes to draw (ms). */
function fxRate(costMs) {
  if (costMs > 60) return 10;
  if (costMs > 40) return 15;
  if (costMs > 26) return 20;
  return 30;
}

function stopFx() {
  fxToken++;
  if (fxRun) {
    fxRun.loop.stop();
    fxRun.view.close();
    fxRun = null;
  }
  fx.hidden = true;
}

let fxSource = null; // where the outline of the subject comes from (src/live/masks.js); null: people

/** Keep something else sharp in the live picture from now on. */
function fxFollow(source) {
  fxSource = source;
  if (!fxRun) return;
  fxRun.view.use(source);
  fxRun.told = false;
  fxRun.judge = fxRun.view.masks + 4; // give it a few outlines before saying that there is nothing
}

/** Why the live picture is not blurred. A portrait may be all the same: without a person it keeps the main thing in the middle sharp. */
function fxNothing() {
  if (fxSource) return 'Nothing found there. Tap another place';
  if (state.mode === 'portrait' && portraits.able) return 'No person in view. Tap what should stay sharp, or the app decides';
  return 'No person in view, so nothing is blurred';
}

let fxFails = 0; // how often the live effect broke down in a row
let fxLong = 1920; // long side of the Cinematic picture; less once this phone has shown that it cannot keep up

/** How far out of focus the background is, as a share of the picture's long side: in Portrait like the photo will be. */
const fxBlur = () => (state.mode === 'cinematic' ? 0.003 + 0.00105 * state.depth : 0.004 + 0.0021 * state.depth);

/** The part of the camera picture the live effect shows, and the size it is drawn in. */
function fxFrame(run, vw, vh) {
  if (state.mode !== 'cinematic') {
    const crop = cropRect(vw, vh, aspectValue(state.aspect, vh > vw), softZoom());
    return { crop, size: fitDims(crop.sw, crop.sh, run.view.way === 'gpu' ? 1280 : 960) };
  }
  // Recording: keep the canvas size fixed even if the phone is rotated.
  if (run.locked) return { crop: cropRect(vw, vh, fx.width / fx.height, 1), size: { w: fx.width, h: fx.height } };
  return { crop: { sx: 0, sy: 0, sw: vw, sh: vh }, size: fitDims(vw, vh, run.view.way === 'gpu' ? fxLong : 1280) };
}

/** The live effect cannot go on: save what has been recorded and set it up again. */
function fxBroken(run) {
  if (run !== fxRun) return;
  if (run.locked) {
    toast('The recording ended early: the background blur stopped working', 4500);
    stopSession();
  }
  fxFails = run.view.frames > 300 ? 1 : fxFails + 1;
  stopFx();
  if (fxFails < 5) startLoops();
  else showHint('Background blur does not work right now', 5000); // the plain picture stays; the next mode change tries again
}

async function startFx() {
  if (fxRun) return;
  const token = ++fxToken;
  let view;
  try {
    showHint('Loading the on-device portrait engine\u2026');
    const { LiveView } = await import('./live/view.js');
    view = await LiveView.open('fx', { source: fxSource });
  } catch (e) {
    log('live blur load failed', e);
    if (token === fxToken) showHint('Background blur could not load: ' + errText(e), 5000);
    return;
  }
  fx = view.canvas;
  if (token !== fxToken) return view.close();
  view.use(fxSource); // it may have been chosen meanwhile
  applyPreview();
  showHint(state.mode === 'cinematic' ? 'Keeps the person sharp and blurs the background' : portraits.able ? 'Tap anything to keep it sharp' : 'Works on people: keep the subject within about 2 m', 3500);
  const run = { view, loop: null, locked: false, told: false, judge: 0 };
  view.onBroken = () => setTimeout(() => fxBroken(run), 0);
  run.loop = new FrameLoop(
    video,
    () => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;
      if (portraying && state.mode === 'portrait') {
        // The plain live picture meanwhile: this effect holds a whole camera frame, 49 MB at 12 MP.
        if (!fx.hidden) view.rest();
        fx.hidden = true;
        return;
      }
      const { crop, size } = fxFrame(run, vw, vh);
      const mirror = state.mode === 'cinematic' && camera.front && state.mirrorFront;
      if (!view.draw(video, crop, size, { mirror, blur: fxBlur(), patient: run.locked })) return;
      if (fx.hidden) fx.hidden = false;
      // Say so when there is nobody to keep sharp (checked about once a second).
      if (view.frames % 30 === 0 && view.frames > 30) {
        if (!view.active && !run.told && view.masks > run.judge) {
          run.told = true;
          showHint(fxNothing());
        } else if (view.active && run.told) {
          run.told = false;
          showHint('');
        }
      }
      if (run.locked || view.frames % 20) return;
      // Keep the controls responsive: if drawing a frame holds up the page on this phone, draw fewer.
      run.loop.maxFps = fxRate(view.cost);
      // Too much for the graphics processor: every fourth frame or more had to be left out.
      if (state.mode === 'cinematic' && fxLong > 1280 && view.missed > 20 && view.missed * 3 > view.frames) {
        log('live blur: smaller picture', { drawn: view.frames, missed: view.missed });
        fxLong = 1280;
      }
    },
    { maxFps: 30 }
  ).start();
  fxRun = run;
}

// ---------------------------------------------------------------------------------------------
// Darkroom: everything that happens to a capture after the moment it was taken.
//
// The shutter never waits for this. A photo is a canvas the instant it is grabbed; encoding it,
// building its thumbnail and filing it happen here, in the background, while the camera is already
// free for the next shot. Recordings are finished here too.

const MAX_WAITING = 2; // full-size photos allowed to wait for developing (each holds about 50 MB)
const LIGHT = 0.5; // the same for a photo that waits in the photo engine: the page keeps only a small copy of it
const LIGHT_DIM = 2016; // longer side of that copy, which is all that is left should the engine fail
const MIC_WAIT_MS = 15000; // long enough to answer the iOS permission prompt
const ENCODER_WAIT_MS = 12000;

const darkroom = {
  pending: 0, // jobs not finished yet
  waiting: 0, // full-size photos held by photo jobs
  chain: Promise.resolve(), // photo jobs run one after another (encoding is processor work)
  waiters: [],

  /**
   * @param {string} what noun used in the error message ("photo", "video")
   * @param {(next: () => void) => Promise<void>} fn next: call it when the photo is in the gallery and something is still
   *        to be done with it; the photos behind it go on then
   * @param {{photo?: boolean, weight?: number}} o photo jobs are serialised and count against MAX_WAITING; the
   *        others (finishing a recording is mostly waiting for the system) start right away
   */
  run(what, fn, o = {}) {
    const weight = o.photo ? (o.weight ?? 1) : 0;
    this.pending++;
    this.waiting += weight;
    showWorking();
    const work = async (next) => {
      try {
        await fn(next);
      } catch (e) {
        log('darkroom: ' + what + ' failed', e);
        toast('Could not save that ' + what + ': ' + errText(e), 4500);
        refreshGalleryButton();
      } finally {
        this.pending--;
        this.waiting -= weight;
        for (const w of this.waiters.splice(0)) w();
        showWorking();
      }
    };
    if (o.photo) {
      this.chain = this.chain.then(() => new Promise((next) => work(next).then(next)));
      return this.chain;
    }
    return work(() => {});
  },

  /** Resolves when another photo of this weight may be taken. */
  async room(weight = 1) {
    while (this.waiting + weight > MAX_WAITING) await new Promise((r) => this.waiters.push(r));
  },

  /** Resolves when nothing is being developed. */
  async idle() {
    while (this.pending > 0) await new Promise((r) => this.waiters.push(r));
  },
};

function showWorking() {
  $('gal').classList.toggle('working', darkroom.pending > 0);
  if (darkroom.pending === 0) galleryChanged();
}

let galleryUrl = null;
let galleryStamp = 0;

/** Count and newest thumbnail on the gallery button. */
async function refreshGalleryButton() {
  const stamp = ++galleryStamp;
  try {
    const [n, last] = await Promise.all([store.count(), store.latest()]);
    if (stamp !== galleryStamp) return; // a newer refresh is already on its way
    $('galcount').textContent = n ? String(n) : '';
    $('gal').setAttribute('aria-label', 'Open gallery' + (n ? ', ' + n + (n > 1 ? ' captures' : ' capture') : ''));
    const thumb = last && store.thumbOf(last);
    const old = galleryUrl;
    galleryUrl = thumb ? URL.createObjectURL(thumb) : null;
    $('gal').style.backgroundImage = galleryUrl ? 'url("' + galleryUrl + '")' : '';
    // Chrome can ask for the old picture once more right after the switch, so it is released a little later.
    if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
    // The stored picture takes over from the instant preview once nothing newer is being developed.
    if (darkroom.pending === 0) $('galprev').hidden = true;
  } catch (e) {
    log('gallery button', e);
  }
}

/** Show a capture in the gallery button the instant it is taken, before it has been developed. */
function showInstant(source, sw, sh) {
  if (!sw || !sh) return;
  try {
    const c = $('galprev');
    const side = Math.min(sw, sh);
    c.getContext('2d', { alpha: false }).drawImage(source, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, c.width, c.height);
    c.hidden = false;
  } catch (e) {
    log('instant preview', e);
  }
}

function onStoreChange() {
  refreshGalleryButton();
  galleryChanged();
  rescue.review();
}

const SCENE = { portrait: 2, night: 3 }; // names the scene in the photo's capture data
const APP = 'Camera ' + (document.body.dataset.build || '').split(' ')[0];

/**
 * A JPEG with its capture date, and a thumbnail. In the worker when there is one: on the page, encoding holds up everything.
 * @param {boolean} here on the page all the same: the worker is slow, not yet proven, or the app is being left
 * @param {(blob: Blob, w: number, h: number, from?: HTMLCanvasElement) => Promise<boolean>} lost is this file black although the picture was not? See develop()
 */
async function encodePhoto(canvas, meta, here = false, lost = async () => false) {
  const size = { w: canvas.width, h: canvas.height };
  if (engine.ready && !here) {
    const made = await soon(engine.encode(canvas, { quality: state.jpegQ, meta }).catch((e) => log('engine encode', e)), PATIENCE_MS);
    if (made && !(await lost(made.blob, size.w, size.h))) return { ...made, ...size };
  }
  const plain = await jpegOf(canvas, lost);
  const thumb = await makeThumb(canvas, size.w, size.h).catch((e) => (log('thumbnail', e), null)); // the gallery then shows the photo itself
  return { blob: await dated(plain, meta), thumb, ...size };
}

/**
 * The canvas as a file, written by the page. When memory is short, or in the background, iOS can hand out a black picture of one
 * pixel without an error (the workers look for it too, see jpeg() there): then once more, as soon as the app is on the screen.
 */
async function jpegOf(canvas, lost) {
  const { width: w, height: h } = canvas;
  for (let again = true; ; again = false) {
    const blob = await withTimeout(canvasToBlob(canvas, 'image/jpeg', state.jpegQ), 15000, 'Encoding the photo');
    const size = await jpegSize(blob); // null: not a JPEG, but still a picture (WebKit bug 335617)
    if (blob.size >= 100 + (w * h) / 2000 && (!size || (size.w === w && size.h === h)) && !(await lost(blob, w, h, canvas))) return blob;
    log('the photo came out wrong', { bytes: blob.size, ...size });
    if (again) {
      await onScreen();
      await sleep(250);
    }
    // When iOS has ended its graphics process, the canvas itself is black by now, and the next file would be as well.
    if (empty(canvas)) throw lostPicture();
    if (!again) throw new Error('Could not encode image');
  }
}

const lostPicture = () => Object.assign(new Error('the phone ran short of memory and dropped the picture. Please take it again'), { lost: true });

/** Nothing in it at all, or everything black. */
const empty = (canvas) => !graySquare(canvas, canvas.width, canvas.height, 256).some((v) => v > 0);

/** Is this photo black all over? The size of the file rules it out for nearly every photo: one colour takes 4 bytes for 16 x 16 pixels. */
async function isBlack(blob, w, h, from) {
  if (blob.size > (w * h) / 32) return false;
  try {
    const picture = await withTimeout(createImageBitmap(blob), 5000, 'Looking at the photo');
    const black = !graySquare(picture, picture.width, picture.height, 256).some((v) => v > 2);
    picture.close();
    return black;
  } catch (e) {
    log('looking at the photo', e);
    return !from || empty(from); // a good photo is not given up because it could not be looked at
  }
}

/** The same JPEG with its capture date, or the file as it is when it cannot be read. */
const dated = (blob, meta) => withExif(blob, meta).catch((e) => (log('capture date', e), blob));

/** Portrait: blur what is behind the person. A photo without the blur is better than none. @returns {Promise<boolean>} the picture was changed */
async function blurBackground(canvas, depth, tap) {
  try {
    const r = await portraitStill(canvas, depth, tap);
    log('portrait', { coverage: +r.coverage.toFixed(3), applied: r.applied });
    if (!r.applied) toast(tap ? 'The blur did not work, so the photo was saved without it' : 'No person found, so the photo was saved without blur', 3600);
    return r.applied;
  } catch (e) {
    log('portrait effect', e);
    toast('The blur is not available right now, so the photo was saved without it', 4500);
    return false;
  }
}

/**
 * Hand a freshly taken photo to the darkroom. Returns immediately.
 * @param {HTMLCanvasElement} canvas the frame as the page saw it; the darkroom owns it from here on (and frees it)
 * @param {string} mode 'photo' | 'burst' | 'portrait' | 'night' | 'pano'
 * @param {{matrix?: number[] | null, portrait?: number, tap?: number[] | null, created?: number, light?: boolean, patience?: number, shot?: {result: Promise<object>} | null}} o
 *        shot: the photo engine is working on a better picture of the same moment; patience: how long to wait for it (ms);
 *        light: canvas is only a small copy; portrait: strength of the blur; tap: what the user chose to stay sharp
 */
function develop(canvas, mode, o = {}) {
  const created = o.created || Date.now();
  const meta = { created, software: APP, scene: SCENE[mode] || 0 };
  const taken = performance.now();
  const { front } = camera;
  if (o.portrait) portraying++;
  showInstant(canvas, canvas.width, canvas.height);
  // Was there anything to see? Asked of the small copy, and not before it is on the screen. When iOS ends its graphics process
  // every canvas turns black without an error, and a photo that turned black must not pass for one of a dark room.
  const light = frames(2).then(() => Math.max(...graySquare($('galprev'), 104, 104))).catch(() => 0);
  const dropped = async (left = (v) => v) => left(await light) > 8 || Math.max(lostAt, mutedAt) > taken - DROP_MS;
  // Noir turns a dim room black, and then a black file is right.
  const filtered = o.matrix ? (v) => v * (o.matrix[0] + o.matrix[1] + o.matrix[2]) + o.matrix[3] : undefined;
  const lost = async (blob, w, h, from) => (await isBlack(blob, w, h, from)) && (await dropped(filtered));
  const better = o.shot && o.shot.result.then(async (m) => {
    if (m.blob && (await lost(m.blob, m.w, m.h))) throw lostPicture();
    return m;
  }).catch((e) => {
    log('engine: keeping the plain frame', e);
    if (mode === 'night') toast('The night frames could not be combined, so a single one was saved', 4500);
    return null;
  });
  let rec = null; // the photo in the gallery, as soon as there is one
  /** Put a picture into the gallery, or in the place of the plain one. */
  const file = async ({ blob, thumb, w, h, info }, more) => {
    if (!rec) rec = store.add({ type: 'image', blob, thumb, created, w, h, mode, size: blob.size });
    else if (!(await store.replace(rec.uid, { blob, thumb, w, h }))) return; // deleted meanwhile
    perf(mode, { size: ((w * h) / 1e6).toFixed(1) + 'MP', kb: Math.round(blob.size / 1024), saved: performance.now() - taken, ...more, ...info });
  };
  /** The canvas has been emptied. If the camera still shows the same thing, take that. @returns {boolean} */
  const again = () => {
    if (!['photo', 'portrait'].includes(mode) || mode !== state.mode || front !== camera.front || document.hidden || camera.queued || !camera.delivers || performance.now() - taken > AGAIN_MS) return false;
    const { vw, vh, ar, zoom, mirror } = frameParams();
    const next = grab(video, vw, vh, { ar, zoom, mirror, readback: !!o.matrix });
    if (!graySquare(next, next.width, next.height).some((v) => v > 8)) {
      freeCanvas(next); // the camera went down as well
      return false;
    }
    freeCanvas(canvas);
    canvas = next;
    return true;
  };
  darkroom.run(
    'photo',
    async (next) => {
      try {
        if (!document.hidden) await frames(2); // let the shutter blink and the instant preview reach the screen first
        const queued = performance.now() - taken;
        let out = null; // what the engine made of it; undefined: not there yet
        if (better) out = engine.trusted ? await fromEngine(better, o.patience) : undefined;
        if (out && out.blob) return await file(out, { queued });
        // The plain frame goes into the gallery first while the engines have yet to prove themselves on this phone, when they
        // take their time, and when the app is being left: what is not finished then may never be.
        const first = out === undefined || document.hidden || (o.portrait && !portraits.proven);
        const plain = async (here) => {
          const write = async () => {
            if (o.matrix) {
              // Looked at before the filter: with one that lifts the shadows an emptied canvas would be grey.
              if (empty(canvas) && (await dropped())) throw lostPicture();
              await applyMatrix(canvas, o.matrix);
            }
            return encodePhoto(canvas, meta, here, lost);
          };
          const made = await write().catch(async (e) => {
            if (!e.lost || !again()) throw e;
            const late = await write();
            toast('The phone dropped the picture, so this one was taken a moment later', 4500);
            return late;
          });
          await file(made, { queued, ...(here && { first: 'plain' }) });
        };
        if (!o.portrait) {
          let failed = null; // the plain frame could not be stored: then the better one has to do
          await plain(first).catch((e) => (failed = e));
          if (first && better) {
            darkroom.run('photo', async () => {
              const late = await better;
              if (late) await file(late, { then: 'better' });
              else if (failed) throw failed;
            });
          } else if (failed) throw failed;
          return;
        }
        /** Store the photo as it is, before it is made into a portrait. Should that fail, the portrait may still come out. */
        let gone = false; // the canvas has been emptied
        const keep = async () => {
          if (!rec) await plain(true).catch((e) => {
            gone = !!e.lost;
            log('the plain portrait', e);
          });
        };
        /** The photo is safe. Making a portrait of it does not hold up the ones behind it any more. */
        const safe = async () => {
          await keep();
          next();
        };
        if (first) {
          await safe();
          if (better && !out) out = await soon(better, PORTRAIT_MS);
          if (gone && !out) throw lostPicture(); // no hard work for a black picture
        }
        if (better && !out) {
          better.then((unused) => unused && unused.picture.close());
          if (o.shot.drop) o.shot.drop(); // not both engines at work at once
        }
        engine.clear();
        // The portrait worker finds what the photo is about, blurs the rest and writes the file.
        let made = null;
        for (let tries = 2; tries; tries--) {
          if (document.hidden) await safe();
          await onScreen();
          const before = lefts;
          const work = portraits.photo(out ? out.picture : canvas, { strength: o.portrait, tap: o.tap || null, quality: state.jpegQ, meta });
          made = await soon(work, PORTRAIT_MS);
          if (made === undefined) {
            await safe();
            made = await work;
          }
          if (lefts === before) break;
          if (out) out.picture.close();
          made = out = null; // made in the background, so it may be wrong: once more, from the plain frame
        }
        if (made && (await lost(made.blob, made.w, made.h))) made = null;
        if (made) {
          if (made.kind === 'none') toast(portraits.able ? 'Saved without blur: ' + (o.tap ? 'nothing found there. Tap another place' : 'tap what should stay sharp') : 'No person found, so the photo was saved without blur', 3600);
          return await file({ ...made, info: { ...(out && out.info), ...made.info } }, { queued });
        }
        // Without it, the older effect on the page, which knows people only. It paints into the only copy: the photo is stored first.
        await (document.hidden ? safe() : keep());
        await onScreen();
        if (out && !out.picture.width) out = null; // it went down with the worker; the plain frame is still there
        if (out) {
          canvas.width = out.w;
          canvas.height = out.h;
          try {
            canvas.getContext('2d', { alpha: false }).drawImage(out.picture, 0, 0);
          } catch (e) {
            log('the picture of the engine', e); // seen below
          }
          out.picture.close();
        }
        if (empty(canvas) && (await dropped())) {
          if (!rec) throw lostPicture();
          toast('The blur is not available right now, so the photo was saved without it', 4500);
          return;
        }
        const before = lefts;
        const blurred = await blurBackground(canvas, o.portrait, o.tap);
        // Painted in the background it may be wrong as well: then the photo stays as it is.
        if (rec && (lefts !== before || !(out || blurred))) return;
        const final = await encodePhoto(canvas, meta, false, lost).catch((e) => {
          if (!rec) throw e;
          log('the portrait could not be written', e);
          toast('The blur is not available right now, so the photo was saved without it', 4500);
        });
        if (final) await file({ ...final, info: out ? out.info : null }, { queued });
      } finally {
        freeCanvas(canvas);
        if (o.portrait) portraying--;
      }
    },
    { photo: true, weight: o.light ? LIGHT : 1 }
  );
}

const PATIENCE_MS = 4000;
const DROP_MS = 5000; // trouble with the graphics so shortly before a photo, or after it, explains why it is black
const AGAIN_MS = 3000; // later than that, a new picture would show something else
const PORTRAIT_MS = 8000;
const leaving = new Set(); // called when the app goes into the background
let lefts = 0; // how often it did
let overdue = 0; // shots the engine still owes us

/** What comes of some work, or undefined when it takes too long or the app is being left. */
async function soon(work, ms) {
  let end;
  const enough = new Promise((resolve) => (end = resolve));
  const timer = setTimeout(end, ms);
  leaving.add(end);
  if (document.hidden) end();
  const value = await Promise.race([work, enough]);
  clearTimeout(timer);
  leaving.delete(end);
  return value;
}

/** What the engine makes of a shot: null when it failed, undefined when it is not there yet. */
async function fromEngine(better, ms = PATIENCE_MS) {
  const out = await soon(better, overdue ? 0 : ms); // shots are made in turn: what comes after a late one cannot be ready
  if (out === undefined) {
    overdue++;
    better.then(() => overdue--);
  }
  return out;
}

/** Resolves when the app is on the screen. In the background iOS drops graphics work without an error. */
const onScreen = () => new Promise((resolve) => (document.hidden ? document.addEventListener('visibilitychange', () => resolve(), { once: true }) : resolve()));

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    backAt = performance.now();
    return;
  }
  lefts++;
  dropMoment();
  dropTap();
  engine.rest();
  for (const end of leaving) end();
});

/**
 * Finish a recording in the background. Returns immediately.
 * @param {string} mode 'video' | 'cinematic' | 'slomo' | 'lapse'
 * @param {(alive: () => void) => Promise<{blob: Blob, raw?: boolean, duration?: number, w?: number, h?: number}>} finish
 *   raw: straight from the recorder; alive() is to be called whenever it gets on, the time limit then starts again
 * @param {{thumb?: Blob | null | Promise<Blob | null>, created: number, duration?: number, w?: number, h?: number}} meta
 */
function developVideo(mode, finish, meta) {
  const t0 = performance.now();
  darkroom.run('video', async () => {
    const out = await patiently(finish, 20000, 'Finishing the recording');
    if (!out || !out.blob || out.blob.size < 800) throw new Error('the recording came out empty');
    if (out.raw) Object.assign(out, await tidied(out.blob, { created: meta.created, seconds: meta.duration }));
    const blob = out.blob;
    await rescue.file(out.take, {
      type: 'video',
      blob,
      thumb: (await meta.thumb) || null,
      created: meta.created,
      w: out.w || meta.w || 0,
      h: out.h || meta.h || 0,
      duration: Math.round(out.duration ?? meta.duration ?? 0),
      mode,
      size: blob.size,
    });
    perf(mode, { finish: performance.now() - t0, mb: (blob.size / 1048576).toFixed(1) });
  });
}

function blink() {
  const s = $('shade');
  s.classList.remove('blink');
  void s.offsetWidth;
  s.classList.add('blink');
}

// ---------------------------------------------------------------------------------------------
// Photo capture

function frameParams() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) throw new Error('The camera is not ready yet');
  return {
    vw,
    vh,
    ar: aspectValue(state.aspect, vh > vw),
    zoom: softZoom(),
    mirror: camera.front && state.mirrorFront,
  };
}

/** The same for pictures that are taken in the camera's queue: by then it has caught up with the fingers, see softZoom. */
const settledParams = () => ({ ...frameParams(), ...(camera.hwZoom && { zoom: 1 }) });

/** Light the scene for a still when the flash setting calls for it. Returns a function that turns it off. */
async function flashOn() {
  if (state.flash === 'off') return null;
  if (state.flash === 'auto' && meanLuma(video) > 52) return null;
  if (camera.hasTorch || camera.front) endShot(); // the last photo is not to see it
  if (camera.hasTorch) {
    await camera.setTorch(true);
    await sleep(480); // let exposure settle under the light
    return () => camera.setTorch(false);
  }
  if (camera.front) {
    $('screenflash').hidden = false;
    await sleep(280);
    return async () => {
      $('screenflash').hidden = true;
    };
  }
  return null;
}

/** No more frames for the last photo: something is about to change what the camera sees, or the next one is due. */
function endShot() {
  if (shot) shot.stop();
  shot = null;
}

let portraying = 0; // portraits being made: the live effect rests
let merging = 0; // photos the engine is still putting together, each from several frames

/**
 * What to ask of the photo engine; null when it is switched off or has enough to do: then the plain frame is the photo.
 * It never works beside the portrait worker: both at full size are too much for a phone with little memory. After the
 * graphics went down under it, it gets fewer frames.
 */
const merge = (wish) => {
  if (!state.enhance || merging >= MAX_WAITING || portraits.photos) return null;
  const o = { most: merging ? 3 : 8, ...wish };
  return engine.strikes ? { ...o, most: Math.min(o.most, wish.least ? 4 : 3), ...(wish.least && { least: 3 }) } : o;
};

/** Can the engine take in a single frame by itself, so that the page needs no full-size copy? Only when it knows that frames arrive upright. */
const engineHolds = () => state.mode === 'photo' && state.enhance && engine.ready && engine.trusted && engine.upright === video.videoWidth + 'x' + video.videoHeight;

/** Is there memory for one more photo now? Two full-size ones may wait, and two more that the engine holds. */
const roomNow = () => darkroom.waiting < (engineHolds() && !systemStills() ? MAX_WAITING + 1 : MAX_WAITING);

/**
 * The picture of this moment: the frame as the page sees it and, when the photo engine is there, its work on the same
 * moment (this frame and the ones that follow it). Nothing is waited for.
 * @param {object | null} wish what to ask of the engine, see Engine.shoot()
 * @param {{readback?: boolean, small?: boolean}} o small: the engine holds the picture, a small copy is enough for the page
 */
function snap(wish, { readback = false, small = false } = {}) {
  const p = frameParams();
  const created = Date.now();
  const crop = { ar: p.ar, zoom: p.zoom, mirror: p.mirror };
  endShot();
  const meta = { created, software: APP, scene: SCENE[state.mode] || 0 };
  // While the camera is still catching up with the zoom, the next frames show something else: then it is this frame alone.
  const mine = wish && !camera.zooming && engine.shoot(video, { rect: cropPixels(p.vw, p.vh, p.ar, p.zoom), mirror: p.mirror, quality: state.jpegQ, meta, ...wish });
  // The page's own copy is what is kept when the engine fails, and what its picture is compared with.
  let canvas;
  try {
    canvas = grab(video, p.vw, p.vh, { ...crop, maxDim: mine && small ? LIGHT_DIM : 0, readback: readback && !mine });
  } catch (e) {
    if (mine) mine.drop();
    throw e;
  }
  if (mine) {
    mine.proof(canvas);
    shot = mine;
    if (wish.most > 1) {
      merging++;
      mine.result.catch(() => {}).then(() => merging--);
    }
  }
  return { canvas, shot: mine, created, light: !!mine && small };
}

/** A photo of this moment, with its filter. */
function photoNow(burst = false) {
  const m = filterMatrix(state.filter, state.ev);
  const matrix = isIdentity(m) ? null : m;
  const small = engineHolds() && (burst || darkroom.waiting >= MAX_WAITING);
  const wish = small ? { look: 'plain', most: 1, matrix } : burst ? null : merge({ look: 'photo', matrix });
  return { ...snap(wish, { small, readback: !!matrix }), matrix };
}

/**
 * A portrait of this moment. The blur is added later, so the engine gives back a picture instead of a file. While
 * another photo is still being made a single frame has to do, see merge(). Also once the graphics went down while a
 * portrait was made: then the portrait worker does its part alone.
 */
const portraitNow = () => ({ ...snap(darkroom.waiting || portraits.strikes ? null : merge({ look: 'photo', out: 'picture' })), portrait: state.depth, tap: subjectTap.at(camera.front && state.mirrorFront) });

// The finger touches the shutter some tenths of a second before it is lifted, and the photo is meant to show what was
// there at the touch. So that moment is kept, and used when the finger is lifted.
const HOLD_MS = 600; // a finger that rests longer is waiting for something: then the moment it is lifted counts
let held = null;

function holdMoment() {
  dropMoment();
  const now = { photo: photoNow, portrait: portraitNow }[state.mode];
  if (!now || busy || session || counting || state.timer || state.flash === 'on' || !camera.live || camera.queued || settling || !roomNow() || systemStills()) return;
  try {
    held = { ...now(), mode: state.mode, timer: setTimeout(dropMoment, HOLD_MS) };
  } catch (e) {
    log('shutter', e);
  }
}

/** The touch was no photo after all, or not of that moment. */
function dropMoment() {
  if (!held) return;
  clearTimeout(held.timer);
  if (held.shot) held.shot.drop();
  freeCanvas(held.canvas);
  held = null;
}

/** Take a still: of the moment of the touch, or of now, under the flash when it is dark. @param {() => object} now */
async function takeStill(now, flash = true) {
  const off = flash ? await flashOn() : null;
  try {
    if (off || (held && held.mode !== state.mode)) dropMoment();
    if (off) await nextFrame(video, 200);
    const still = held || now();
    clearTimeout(still.timer);
    held = null;
    blink();
    if (off && still.shot) await still.shot.taken; // the light stays on for every frame
    return still;
  } finally {
    if (off) await off();
  }
}

/** Take a photo. Done as soon as the frame is in hand; developing happens in the darkroom. */
async function shootPhoto(burst = false) {
  const t0 = performance.now();
  let stuck = false; // a system photo failed, so the camera has to be opened again, see systemStill()
  if (!burst && systemStills() && (await shootSystem(() => (stuck = true)))) return;
  const still = await takeStill(() => photoNow(burst), !burst && !stuck);
  perf('shutter', { grab: performance.now() - t0, moment: still.timer ? 'touch' : 'release' });
  develop(still.canvas, burst ? 'burst' : 'photo', still);
  if (stuck) Promise.resolve(still.shot && still.shot.taken).then(() => openCamera(true)); // the frames for this photo come first
}

async function shootPortrait() {
  const still = await takeStill(portraitNow);
  develop(still.canvas, 'portrait', still);
}

const systemStills = () => state.sysStill && systemStillSupported();

/** Experimental: the iOS still pipeline, verified against the live view. False when its picture cannot be trusted. */
async function shootSystem(onStuck) {
  const matrix = filterMatrix(state.filter, state.ev);
  const plain = isIdentity(matrix);
  const created = Date.now();
  const p = settledParams();
  const sys = await systemStill({ camera, video, flash: state.flash, onStuck });
  if (!sys) return false;
  blink();
  try {
    const swap = sys.t.rot === 90 || sys.t.rot === 270;
    const ow = swap ? sys.h : sys.w;
    const oh = swap ? sys.w : sys.h;
    const untouched = sys.t.rot === 0 && !sys.t.flip && !p.mirror && p.zoom === 1 && plain && Math.abs(ow / oh - p.ar) < 0.012;
    if (untouched) {
      const thumb = await makeThumb(sys.img, sys.w, sys.h).catch((e) => (log('thumbnail', e), null)); // the photo itself is in hand
      const blob = await dated(sys.blob, { created, software: APP }); // it keeps the data of the camera when there is any
      store.add({ type: 'image', blob, thumb, created, w: sys.w, h: sys.h, mode: 'photo', size: blob.size });
      return true;
    }
    const oriented = orient(sys.img, sys.w, sys.h, sys.t);
    const canvas = grab(oriented, ow, oh, { ar: p.ar, zoom: p.zoom, mirror: p.mirror, readback: !plain });
    freeCanvas(oriented);
    develop(canvas, 'photo', { matrix: plain ? null : matrix, created });
    return true;
  } finally {
    sys.release();
  }
}

const NIGHT = { look: 'night', most: 10, least: 8 };
const NIGHT_WAIT_MS = 5000;
const countNight = (n, total) => ($('busytext').textContent = 'Hold still\u2026 ' + Math.min(n, total) + '/' + total);

/** Night in the photo engine: slower frames let more light in, ten of them become one picture at full size. */
async function shootNightFast(t0, wish) {
  const slow = await camera.setFrameRate(5);
  try {
    if (slow) await sleep(900); // let auto-exposure settle on the longer shutter
    const still = snap({ ...wish, span: slow ? 3600 : 1500, progress: (n) => countNight(n, wish.most) });
    if (!still.shot) {
      freeCanvas(still.canvas); // a single frame is no night photo
      return false;
    }
    blink();
    const used = await still.shot.taken;
    perf('night capture', { frames: used, ms: performance.now() - t0 });
    develop(still.canvas, 'night', { ...still, patience: 12000 });
    return true;
  } finally {
    if (slow) camera.setFrameRate(streamSpec().fps);
  }
}

async function shootNight() {
  endShot();
  if (darkroom.pending) {
    // Ten frames beside photos that are still being made need too much memory, and the engine would take fewer of them.
    document.body.classList.add('busy');
    await Promise.race([darkroom.idle(), sleep(NIGHT_WAIT_MS)]);
  }
  const p = settledParams();
  const t0 = performance.now();
  setBusy('Hold still\u2026');
  const wish = merge(NIGHT);
  if (engine.ready && wish && (await shootNightFast(t0, wish))) return;
  const { canvas, used } = await captureNight({
    video,
    camera,
    ar: p.ar,
    zoom: p.zoom,
    mirror: p.mirror,
    count: 10,
    restoreFps: streamSpec().fps,
    onProgress: countNight,
  });
  blink();
  perf('night capture', { frames: used, ms: performance.now() - t0 });
  develop(canvas, 'night', { created: Date.now() });
}

/** Run a capture; nothing else may start until the frame is in hand (not until it is saved). */
async function guarded(fn) {
  if (busy) return;
  busy = true;
  try {
    if (!roomNow()) {
      // Two full-size photos are still being developed: wait for one, and show that we are waiting.
      document.body.classList.add('busy');
      while (!roomNow()) await new Promise((r) => darkroom.waiters.push(r));
    }
    await fn();
  } catch (e) {
    log('capture failed', e);
    toast(errText(e), 4000);
  } finally {
    busy = false;
    setBusy(null);
    document.body.classList.remove('busy');
  }
}

/** Run a still capture, after the self-timer if one is set. */
async function runTimed(fn) {
  if (state.timer > 0) {
    const ok = await countdown(state.timer);
    if (!ok) return;
  }
  await guarded(fn);
}

function countdown(seconds) {
  return new Promise((resolve) => {
    const box = $('count');
    let left = seconds;
    box.textContent = String(left);
    box.hidden = false;
    const finish = (ok) => {
      clearInterval(counting.timer);
      counting = null;
      box.hidden = true;
      resolve(ok);
    };
    counting = {
      cancel: () => finish(false),
      timer: setInterval(() => {
        left--;
        if (left <= 0) finish(true);
        else box.textContent = String(left);
      }, 1000),
    };
  });
}

async function startBurst() {
  if (busy || session || counting || state.mode !== 'photo' || !camera.live || camera.queued) return;
  dropMoment();
  burstOn = true;
  busy = true;
  let n = 0;
  const info = $('info');
  try {
    while (burstOn && n < 60) {
      await darkroom.room(engineHolds() ? LIGHT : 1); // the burst runs as fast as photos can be developed
      if (!burstOn) break;
      await shootPhoto(true);
      n++;
      info.textContent = n + (n === 1 ? ' shot' : ' shots');
      info.hidden = false;
      await nextFrame(video, 120);
    }
  } catch (e) {
    log('burst', e);
    toast(errText(e));
  } finally {
    burstOn = false;
    busy = false;
    setTimeout(updateInfo, 900);
  }
}

// ---------------------------------------------------------------------------------------------
// Recording-style sessions (video, cinematic, slo-mo, time-lapse, pano)

function setRecordingUi(on) {
  document.body.classList.toggle('recording', on);
  $('hud').hidden = !on || (session && session.kind === 'pano');
  $('still').hidden = !(on && session && (session.kind === 'video' || session.kind === 'cinematic'));
  $('modes').inert = on;
  shutter.setAttribute('aria-label', on ? 'Stop' : 'Shutter');
  clearInterval(hudTimer);
  if (on) {
    const tick = () => {
      if (session && session.hud) $('hudtext').textContent = session.hud();
    };
    tick();
    hudTimer = setInterval(tick, 250);
  } else {
    $('hudtext').textContent = '';
  }
  renderZoom();
  updateInfo();
}

/**
 * End the running session. Returns at once: recording stops at this instant, the controls and the
 * camera are free again immediately, and the file is finished in the darkroom.
 */
function stopSession() {
  if (starting) starting.cancel();
  if (!session) return;
  const s = session;
  session = null;
  setRecordingUi(false);
  try {
    s.stop();
  } catch (e) {
    log('session stop failed', e);
    toast(errText(e), 4000);
  }
}

/** Thumbnail of what the camera sees now. Never holds a recording up: gives up after a moment. */
async function posterThumb() {
  try {
    return await withTimeout(makeThumb(video, video.videoWidth, video.videoHeight), 1500, 'Thumbnail');
  } catch {
    return null;
  }
}

const mic = new Mic();

/** A running camera means that the permission question for it is answered. The one for the microphone must not get in its way. */
function prepareSound() {
  if (camera.live && state.audio && (state.mode === 'video' || state.mode === 'cinematic')) mic.open();
  else mic.close();
}

/**
 * Gets the slow things out of the way while a recording mode is on screen, so that the tap itself starts the recording: opening the
 * microphone, checking the WebGL canvas, trying out the video encoder.
 */
function prepareRecording() {
  const m = state.mode;
  prepareSound();
  if (!camera.live) return;
  if (m === 'video' && camera.front) gpuPaints(video);
  if ((m === 'slomo' || m === 'lapse') && webCodecsAvailable()) {
    const d = fitDims(video.videoWidth, video.videoHeight, m === 'slomo' ? 1280 : 1920);
    warmEncoder(d.w, d.h).catch((e) => log('encoder', e));
  }
}

/** Sound for a recording: { stream, track }. stopStream(stream) gives it back. Without an answer in time it goes ahead without sound. */
async function micTrack() {
  if (!state.audio) return { stream: null, track: null };
  if (!mic.track) {
    try {
      await withTimeout(mic.open(true), MIC_WAIT_MS, 'Microphone');
    } catch (e) {
      log('mic', e);
      toast('Recording without sound (the microphone did not answer)');
      return { stream: null, track: null };
    }
    if (!mic.track) toast(mic.refused ? 'Recording without sound (microphone not allowed)' : 'Recording without sound (no microphone)');
  }
  return mic.use();
}

/** The same without waiting: null while the microphone still has to be opened. */
const soundNow = () => (!state.audio ? { stream: null, track: null } : mic.track ? mic.use() : null);

/**
 * Something takes the microphone away (an alarm, a call). From then on the times in the film are wrong, so it ends there.
 * @returns {() => void} stops listening: the microphone stays open for the next recording
 */
function endWithSound(track, running) {
  const off = new AbortController();
  const gone = () => {
    if (!running()) return;
    log('microphone interrupted', track.readyState);
    toast('The recording ended here: the microphone was interrupted', 4000);
    stopSession();
  };
  for (const type of track ? ['mute', 'ended'] : []) track.addEventListener(type, gone, { signal: off.signal });
  return () => off.abort();
}

const CANCELLED = new Error('Cancelled');
let starting = null; // from the tap until the recording runs: { off: rejects when called off, cancel() }
let startingTimer = 0;

/** Usually a recording starts at once and nothing of this is seen. When something still has to open, the shutter says "starting". */
function setStarting(on) {
  if (on) {
    let cancel;
    const off = new Promise((_, reject) => (cancel = () => reject(CANCELLED)));
    off.catch(() => {}); // most of the time nobody is waiting
    starting = { off, cancel };
    startingTimer = setTimeout(() => {
      $('hudtext').textContent = 'Starting\u2026';
      $('hud').hidden = false;
    }, 200);
  } else {
    starting = null;
    clearTimeout(startingTimer);
    if (!session) $('hud').hidden = true;
  }
  document.body.classList.toggle('arming', on);
}

/**
 * Waits for something a recording cannot start without. A second tap on the shutter, or leaving the app, ends the wait.
 * @param {(value: any) => void} giveBack called with what arrives after that
 */
function needed(promise, giveBack = () => {}) {
  const p = Promise.race([promise, starting.off]);
  p.catch(() => promise.then(giveBack, () => {}));
  return p;
}

/** The picture for the gallery arrives a moment after the start, and well before the first piece goes to the disk (see rescue.js). */
function keepThumb(rec, thumb) {
  thumb.then((t) => (rec.take.info.thumb = t));
}

async function startVideo() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw) throw new Error('The camera is not ready yet');
  let created = Date.now();
  const tap = performance.now();
  // With the microphone open already, nothing here waits: the recorder starts inside the tap's own handler. On iOS 27 it has to,
  // otherwise the microphone goes silent and no file is written (WebKit bug 325916).
  const ready = soundNow();
  const inTap = !!ready;
  const sound = ready || (await needed(micTrack(), (m) => stopStream(m.stream)));
  let fps = state.videoFps;
  try {
    fps = Math.round(camera.track.getSettings().frameRate) || fps;
  } catch {
    /* keep requested */
  }

  // Front camera: record a canvas we draw ourselves (orientation is then fixed in the pixels).
  let useCanvas = camera.front && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  let withSound = !!sound.track;
  let feed = null;
  let rec = null;
  let thumb = null; // a promise
  let t0 = 0;
  let w = vw;
  let h = vh;
  let me = null; // this recording's session object

  const begin = () => {
    let videoTrack = camera.track;
    w = vw;
    h = vh;
    if (useCanvas) {
      const d = fitDims(vw, vh, 1920);
      feed = new CanvasFeed({
        video,
        width: d.w,
        height: d.h,
        fps,
        mirror: state.mirrorFront,
        onLost: () => {
          if (session !== me) return;
          toast('The recording ended here: iOS took the graphics memory', 4000);
          stopSession();
        },
      });
      videoTrack = feed.start();
      w = d.w;
      h = d.h;
    }
    const mime = pickMime({ hevc: state.hevc, audio: withSound });
    rec = new Recording({
      videoTrack,
      audioTrack: withSound ? sound.track : null,
      mime,
      videoBits: videoBitrate(w, h, feed ? feed.fps : fps, state.hevc && mime.includes('hvc1')),
      about: { mode: 'video', created, w, h },
      onStall,
    }).start();
    t0 = performance.now();
    thumb = thumb || posterThumb();
    keepThumb(rec, thumb);
  };

  /** No data at all after several seconds: start again without the most likely cause. */
  const onStall = () => {
    if (!me || session !== me) return;
    const soundFirst = !inTap || !useCanvas; // see above; else the canvas may give no pictures on this device
    if (withSound && soundFirst) {
      withSound = false;
      mic.renew(); // it is dead; the next recording gets a new one
    } else if (useCanvas) useCanvas = false;
    else {
      toast('The recorder gives no data. Please stop and try again.', 5000);
      return;
    }
    log('recorder stalled; falling back', { sound: withSound, canvas: useCanvas });
    rec.take.queue = null; // what it may still deliver is not kept, so it must not come back at the next start either
    try {
      if (rec.active) rec.rec.stop();
    } catch {
      /* it did not work anyway */
    }
    if (feed) feed.stop();
    feed = null;
    created = Date.now();
    try {
      begin();
      toast(sound.track && !withSound ? 'Recording restarted without sound: the first seconds were not captured' : 'Recording restarted: the first seconds were not captured', 4000);
    } catch (e) {
      log('fallback recorder failed', e);
      toast(errText(e), 4000);
      stopSession();
    }
  };

  try {
    begin();
  } catch (e) {
    if (feed) feed.stop();
    stopStream(sound.stream);
    throw e;
  }
  perf('video start', { ms: t0 - tap, sound: withSound ? 'yes' : 'no', source: feed ? (feed.painter.gpu ? 'webgl' : '2d') : 'camera', intap: inTap ? 'yes' : 'no' });
  const deaf = endWithSound(sound.track, () => session === me && withSound);
  me = session = {
    kind: 'video',
    hud: () => fmtTime((performance.now() - t0) / 1000),
    stop: () => {
      deaf();
      const duration = (performance.now() - t0) / 1000;
      const usedFeed = feed;
      const size = { w, h };
      // The recorder stops here and now; its file arrives a moment later.
      const file = rec.stop().finally(() => {
        if (usedFeed) usedFeed.stop();
        stopStream(sound.stream);
      });
      showInstant(video, video.videoWidth, video.videoHeight);
      developVideo('video', async (alive) => ({ ...(await rec.watched(file, alive)), duration, ...size }), { thumb, created, duration, ...size });
    },
  };
  setRecordingUi(true);
}

async function startCinematic() {
  if (!fxRun) throw new Error('Background blur is still loading');
  const created = Date.now();
  const sound = soundNow() || (await needed(micTrack(), (m) => stopStream(m.stream))); // see startVideo
  if (!fxRun || !fxRun.view.frames) { // without a first frame the canvas does not have its size yet
    stopStream(sound.stream);
    throw new Error('Background blur is still loading');
  }
  const run = fxRun;
  run.locked = true;
  let stream = null;
  let rec;
  try {
    stream = fx.captureStream(); // one recorded frame for each one drawn; a rate of its own would drop some
    const videoTrack = stream.getVideoTracks()[0];
    const mime = pickMime({ hevc: false, audio: !!sound.track });
    const about = { mode: 'cinematic', created, w: fx.width, h: fx.height };
    const onStall = () => toast('The recorder gives no data. Please stop and try again.', 5000);
    rec = new Recording({ videoTrack, audioTrack: sound.track, mime, videoBits: videoBitrate(fx.width, fx.height, 30), about, onStall }).start();
  } catch (e) {
    run.locked = false;
    stopStream(stream);
    stopStream(sound.stream);
    throw e;
  }
  const t0 = performance.now();
  const thumb = posterThumb();
  keepThumb(rec, thumb);
  const w = fx.width;
  const h = fx.height;
  const deaf = endWithSound(sound.track, () => session === me);
  const me = (session = {
    kind: 'cinematic',
    hud: () => fmtTime((performance.now() - t0) / 1000),
    stop: () => {
      deaf();
      const duration = (performance.now() - t0) / 1000;
      if (rec.stalled && !rec.bytes) mic.renew(); // most likely it is dead; the next recording gets a new one
      const file = rec.stop();
      run.locked = false;
      const last = run.view.snapshot();
      if (last) showInstant(last, w, h);
      freeCanvas(last);
      developVideo(
        'cinematic',
        async (alive) => {
          try {
            return { ...(await rec.watched(file, alive)), duration, w, h };
          } finally {
            stopStream(stream);
            stopStream(sound.stream);
          }
        },
        { thumb, created, duration, w, h }
      );
    },
  });
  setRecordingUi(true);
}

async function startSloMo() {
  const created = Date.now();
  const thumb = posterThumb();
  const slo = new SloMo({
    video,
    factor: state.slomo,
    created,
    mirror: camera.front && state.mirrorFront,
    onLimit: (e) => {
      toast(e ? 'The video encoder stopped, so the clip ends here' : 'Slo-mo clips are limited to 20 seconds');
      stopSession();
    },
  });
  try {
    await needed(withTimeout(slo.start(), ENCODER_WAIT_MS, 'Video encoder'));
  } catch (e) {
    slo.abort();
    throw e;
  }
  session = {
    kind: 'slomo',
    hud: () => fmtTime(slo.seconds) + ' \u2192 ' + fmtTime(slo.seconds * state.slomo),
    stop: () => {
      showInstant(video, video.videoWidth, video.videoHeight);
      let alive = null;
      const file = slo.stop(() => alive && alive()); // capturing stops now; the encoder finishes in the background
      developVideo(
        'slomo',
        async (progress) => {
          alive = progress;
          const out = await file;
          log('slomo', { sourceFps: Math.round(out.sourceFps), blended: out.blended, frames: out.frames });
          return out;
        },
        { thumb, created }
      );
    },
  };
  setRecordingUi(true);
}

async function startLapse() {
  const created = Date.now();
  const thumb = posterThumb();
  const lapse = new Lapse({
    video,
    interval: state.lapseInterval,
    created,
    mirror: camera.front && state.mirrorFront,
    onLimit: (e) => {
      toast(e ? 'The video encoder stopped, so the time-lapse ends here' : 'Time-lapse reached its 2-minute maximum');
      stopSession();
    },
  });
  try {
    await needed(withTimeout(lapse.start(), ENCODER_WAIT_MS, 'Video encoder'));
  } catch (e) {
    lapse.abort();
    throw e;
  }
  session = {
    kind: 'lapse',
    hud: () => fmtTime(lapse.seconds) + ' \u2192 ' + fmtTime(lapse.frames / 30),
    stop: () => {
      showInstant(video, video.videoWidth, video.videoHeight);
      let alive = null;
      const file = lapse.stop(() => alive && alive());
      developVideo('lapse', (progress) => ((alive = progress), file), { thumb, created });
    },
  };
  setRecordingUi(true);
}

async function startPano() {
  const created = Date.now();
  const prev = $('panoprev');
  prev.getContext('2d').clearRect(0, 0, prev.width, prev.height);
  for (let i = 0; camera.zooming && i < 20; i++) await sleep(30); // a lens that was just chosen: its pictures come a little later
  if (!camera.live) throw new Error('The camera is not ready yet');
  if (camera.canLockWb) camera.setWbLock(true); // steadier colour across the sweep
  const unlock = () => camera.canLockWb && !state.wbLock && camera.setWbLock(false);
  let warned = '';
  const pano = new Pano(
    video,
    {
      onWarn: (m) => showHint((warned = m), 2200),
      onAutoStop: (why) => {
        if (why === 'full') toast('Panorama complete');
        else if (why === 'failed') toast('The panorama ends here: not enough memory', 4000);
        stopSession();
      },
      onProgress: (p) => {
        $('panoline').style.transform = 'translateY(' + clamp(p.drift * prev.height * 0.9, -30, 30).toFixed(1) + 'px)';
      },
    },
    { zoom: camera.hwZoom ? camera.zoom : 1, preview: prev }
  );
  try {
    pano.start();
  } catch (e) {
    unlock();
    throw e;
  }
  $('panobar').hidden = false;
  showHint('Move slowly and steadily to one side. Tap the shutter to finish.', 4000);
  session = {
    kind: 'pano',
    pano,
    stop: () => {
      if ($('hint').textContent === warned) showHint(''); // advice for a sweep that is over
      $('panobar').hidden = true;
      $('panoline').style.transform = '';
      unlock();
      const t0 = performance.now();
      const canvas = pano.stop(); // the stitching was done during the sweep
      if (!canvas) {
        toast('Move the phone sideways while capturing to make a panorama', 3600);
        return;
      }
      perf('pano sweep', { frames: pano.frames, perFrame: pano.cost.toFixed(1) + 'ms', strips: pano.parts.length, finish: performance.now() - t0 });
      develop(canvas, 'pano', { created });
    },
  };
  setRecordingUi(true);
}

// Photo while recording a video.
$('still').addEventListener('click', () => {
  if (!session || busy) return;
  if (darkroom.waiting >= MAX_WAITING) return; // two photos already waiting: skip, do not stall the recording
  try {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let canvas;
    if (session.kind === 'cinematic' && fxRun) canvas = fxRun.view.snapshot();
    if (!canvas) canvas = grab(video, vw, vh, { mirror: camera.front && state.mirrorFront });
    blink();
    develop(canvas, 'photo');
  } catch (e) {
    toast(errText(e));
  }
});

// ---------------------------------------------------------------------------------------------
// System camera ("borrow" the native iOS capture screen)

function openNative() {
  const input = state.nativeKind === 'video' ? $('pickvideo') : $('pickphoto');
  input.setAttribute('capture', state.facing === 'user' ? 'user' : 'environment');
  input.value = '';
  nativeOpen = true;
  input.click(); // must stay synchronous inside the tap
}

/** The system capture sheet has gone away: take the camera back if iOS did not return it. */
function nativeClosed() {
  if (!nativeOpen) return;
  nativeOpen = false;
  reviveCamera(700);
}

function loadImage(url) {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img.decode().then(() => img);
}

function videoPoster(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let done = false;
    const finish = async (ok) => {
      if (done) return;
      done = true;
      let thumb = null;
      const meta = { w: v.videoWidth || 0, h: v.videoHeight || 0, duration: Number.isFinite(v.duration) ? v.duration : 0 };
      if (ok && meta.w) {
        try {
          thumb = await makeThumb(v, meta.w, meta.h);
        } catch {
          /* no poster */
        }
      }
      v.removeAttribute('src');
      v.load();
      resolve({ thumb, ...meta });
    };
    v.addEventListener('loadeddata', () => {
      try {
        v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
      } catch {
        finish(true);
      }
    });
    v.addEventListener('seeked', () => finish(true));
    v.addEventListener('error', () => finish(false));
    setTimeout(() => finish(v.readyState >= 2), 6000);
    v.src = url;
  });
}

/** File handed back by the iOS capture screen: filed in the background like any other capture. */
function importNative(file) {
  if (!file) return;
  const isImage = /^image\//.test(file.type);
  const isVideo = /^video\//.test(file.type);
  if (!isImage && !isVideo) {
    toast('That file type is not supported');
    return;
  }
  const created = Date.now();
  darkroom.run(isImage ? 'photo' : 'video', async () => {
    const url = URL.createObjectURL(file);
    try {
      let blob = file.slice(0, file.size, file.type); // drop the file name
      if (isImage) {
        if (/jpe?g$/.test(file.type)) blob = await dated(blob, { created }); // iOS hands it over without a date
        const img = await withTimeout(loadImage(url), 20000, 'Reading the photo');
        const thumb = await makeThumb(img, img.naturalWidth, img.naturalHeight).catch((e) => (log('thumbnail', e), null));
        store.add({ type: 'image', blob, thumb, created, w: img.naturalWidth, h: img.naturalHeight, mode: 'native', size: blob.size });
      } else {
        const meta = await videoPoster(url);
        store.add({ type: 'video', blob, thumb: meta.thumb, created, w: meta.w, h: meta.h, duration: Math.round(meta.duration), mode: 'native', size: blob.size });
      }
      toast('Added to the gallery');
    } finally {
      URL.revokeObjectURL(url);
    }
  });
}

for (const id of ['pickphoto', 'pickvideo']) {
  const input = $(id);
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.value = '';
    importNative(file);
    nativeClosed();
  });
  input.addEventListener('cancel', nativeClosed);
}
// If neither event arrives, the first touch on the page proves the sheet is gone.
document.addEventListener('pointerdown', nativeClosed, true);

// ---------------------------------------------------------------------------------------------
// Shutter

async function onShutter() {
  if (counting) {
    counting.cancel();
    return;
  }
  if (session) {
    stopSession();
    return;
  }
  if (busy) {
    if (starting) starting.cancel(); // second tap while the recording is still starting
    return;
  }
  if (state.mode === 'native') {
    openNative();
    return;
  }
  if (camera.queued || use.resting || settling) {
    if (PHOTO_FAMILY.includes(state.mode)) {
      tapWaiting = performance.now(); // taken as soon as the camera is ready, see takeWaiting()
      document.body.classList.add('tapped'); // the grey button says that the tap has arrived; not 'busy', which shuts out every touch
    } else {
      // Not started later by itself: on iOS 27 a recording has to start inside a tap to get its sound, see startVideo().
      showHint('The camera is getting ready. Tap again to start.', 2500);
    }
    return;
  }
  if (!camera.live) return;
  closeTray();
  switch (state.mode) {
    case 'photo':
      return runTimed(() => shootPhoto(false));
    case 'portrait':
      return runTimed(shootPortrait);
    case 'night':
      return runTimed(shootNight);
    default:
      break;
  }
  // Recording-style modes: starting must not overlap anything else.
  busy = true;
  setStarting(true);
  try {
    if (state.mode === 'video') await startVideo();
    else if (state.mode === 'cinematic') await startCinematic();
    else if (state.mode === 'slomo') await startSloMo();
    else if (state.mode === 'lapse') await startLapse();
    else if (state.mode === 'pano') await startPano();
  } catch (e) {
    log('start failed', e);
    if (e !== CANCELLED) toast(errText(e), 4000);
    session = null;
    setRecordingUi(false);
  } finally {
    busy = false;
    setStarting(false);
  }
}

const shutter = $('shutter');
let pressed = false;
let holdTimer = 0;
let startsOnTouchend = false;
shutter.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  pressed = true;
  holdMoment();
  try {
    shutter.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  clearTimeout(holdTimer);
  if (state.mode === 'photo' && !busy && !session && !counting && !state.timer) {
    holdTimer = setTimeout(() => {
      if (pressed) startBurst();
    }, 400);
  }
});
shutter.addEventListener('pointerup', (e) => {
  if (!pressed) return;
  pressed = false;
  clearTimeout(holdTimer);
  if (burstOn) {
    burstOn = false;
    return;
  }
  // The system capture sheet may only be opened from a click, so that mode waits for the click event.
  if (state.mode === 'native' && !session && !counting) return;
  // A recording starts in "touchend", which follows at once: that is the handler WebKit bug 325916 names as the one that works.
  startsOnTouchend = e.pointerType === 'touch' && 'ontouchend' in window && isVideoKind() && !session && !busy;
  if (!startsOnTouchend) onShutter();
});
shutter.addEventListener('touchend', () => {
  if (startsOnTouchend) onShutter();
  startsOnTouchend = false;
});
shutter.addEventListener('pointercancel', () => {
  pressed = false;
  clearTimeout(holdTimer);
  dropMoment();
  burstOn = false;
});
shutter.addEventListener('click', (e) => {
  const nativeTap = state.mode === 'native' && !session && !counting;
  if (e.detail === 0 || nativeTap) onShutter(); // keyboard / assistive activation, or System mode
});

// ---------------------------------------------------------------------------------------------
// Other buttons

$('flip').addEventListener('click', async () => {
  if (session || busy || counting) return;
  dropTap(); // it was meant for the other camera
  state.facing = state.facing === 'environment' ? 'user' : 'environment';
  state.deviceId = '';
  state.zoom = 1;
  state.torch = false;
  persist();
  closeTray();
  await openCamera(true);
});

$('gal').addEventListener('click', () => {
  if (session || busy) return;
  stopLoops();
  openGallery();
});

$('startbtn').addEventListener('click', () => openCamera(true));

// ---------------------------------------------------------------------------------------------
// Level

const levelEl = $('level');
const level = new Level((roll) => {
  if (roll == null || !state.level) {
    levelEl.hidden = true;
    return;
  }
  // Measure against the nearest upright orientation, so it also works with rotation lock on.
  const rel = roll - 90 * Math.round(roll / 90);
  levelEl.hidden = false;
  levelEl.querySelector('.bar').style.transform = 'rotate(' + (-rel).toFixed(1) + 'deg)';
  levelEl.classList.toggle('flat', Math.abs(rel) < 1);
});

async function setLevel(on) {
  if (on) {
    const ok = await level.enable();
    if (!ok) {
      toast('Motion access was not allowed, so the level cannot be shown');
      return false;
    }
  } else level.disable();
  state.level = on;
  persist();
  return true;
}

// ---------------------------------------------------------------------------------------------
// Settings changes

function set(key, value) {
  state[key] = value;
  persist();
  switch (key) {
    case 'deviceId':
      state.zoom = 1;
      openCamera(true);
      break;
    case 'videoRes':
    case 'videoFps':
      if (state.mode === 'video') openCamera();
      renderTop();
      break;
    case 'grid':
    case 'mirrorFront':
      applyPreview();
      break;
    case 'qr':
      startLoops();
      break;
    case 'wbLock':
      camera.setWbLock(value);
      break;
    case 'lapseInterval':
    case 'slomo':
      renderTop();
      updateInfo();
      break;
    case 'enhance':
      if (value) {
        engine.forgive();
        startEngine();
      }
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------------------------
// App lifecycle

async function pauseApp() {
  if (counting) counting.cancel();
  burstOn = false;
  stopSession(); // immediate: the recording is finished in the background
  stopLoops();
  await camera.stop();
}

// Visibility changes are applied one at a time and each step looks at the state the page is in when
// it runs. A quick trip away and back while a recording is still being saved must end with the camera
// running, not with a stop that arrives after the restart.
let lifeChain = Promise.resolve();
function syncLifecycle() {
  lifeChain = lifeChain
    .then(async () => {
      if (document.hidden) await pauseApp();
      else {
        store.retry(); // the disk may answer again now (other tabs closed, connection restored)
        checkForUpdate();
        if (started && !camera.live && !camera.opening) await openCamera(true);
        else if (camera.live) frozen.end();
      }
    })
    .catch((e) => log('lifecycle', e));
}
document.addEventListener('visibilitychange', () => {
  use.touched = performance.now(); // coming back counts as a touch
  use.covered = 0;
  // Something to look at until the camera is back. While nobody can look, no time limit runs.
  if (started) frozen.hold(document.hidden ? 0 : undefined);
  syncLifecycle();
});
// iOS sometimes pauses the preview element after an interruption even though the camera is fine.
video.addEventListener('pause', () => {
  if (!document.hidden && camera.live && video.srcObject) video.play().catch(() => {});
});
window.addEventListener('pagehide', () => {
  engine.rest();
  if (camera.live) camera.stop();
});

let layoutRaf = 0;
function scheduleLayout() {
  cancelAnimationFrame(layoutRaf);
  layoutRaf = requestAnimationFrame(() => {
    layout();
    centerMode(false);
  });
}
window.addEventListener('resize', scheduleLayout);
window.addEventListener('orientationchange', () => setTimeout(scheduleLayout, 250));
video.addEventListener('resize', () => {
  layout();
  updateInfo();
});

// Keep the page from zooming or showing callouts; this is an app surface.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest || !e.target.closest('.viewstage, .diag')) e.preventDefault();
});
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false }
);

window.addEventListener('error', (e) => log('error', e.message || String(e.error)));
window.addEventListener('unhandledrejection', (e) => log('rejection', e.reason));

/** The photo engine proves itself in the background once the camera is running. Photos taken before that are developed on the page. */
async function startEngine() {
  if (await engine.start()) engine.colour(video);
}

const app = {
  state,
  camera,
  engine,
  set,
  setLevel,
  videoResNow,
  videoResOptions,
  videoFpsOptions,
  refreshGalleryButton,
  offlineStatus: () => offlineStatus(),
  stalls: new StallWatch(() => busy || !!counting || darkroom.pending > 0),
};

async function init() {
  // Refuse to run inside someone else's frame (GitHub Pages cannot send a frame-ancestors header).
  if (window.top !== window.self) {
    document.body.textContent = 'This app cannot run inside another page.';
    return;
  }
  if (!modeAvailable(state.mode)) state.mode = 'photo';
  initDialog();
  initGallery({ onChange: refreshGalleryButton, pending: () => darkroom.pending });
  initSettings(app);
  initEnhance({ idle: () => !busy && !session && !darkroom.pending && !fxRun }); // the live effect needs the graphics processor
  $('flip').append(icon('flip'));
  shutter.addEventListener('pointerdown', () => state.mode !== 'native' && app.stalls.run(state.mode), true); // before the capture itself starts
  renderModes();
  renderTop();
  applyPreview();
  layout();
  // Storage starts in the background; nothing below waits for it.
  store.init({ onChange: onStoreChange, onNotice: (message) => toast(message, 7000), onClear: rescue.wipe });
  rescue.start({ onFound: (n) => toast(n > 1 ? 'Recovered ' + n + ' recordings' : 'Recovered a recording', 5000) });
  store.requestPersistence();
  refreshGalleryButton();

  // The level needs a tap before iOS will hand over motion data.
  if (state.level && Level.supported()) {
    const arm = async () => {
      if (levelArmed) return;
      levelArmed = true;
      document.removeEventListener('click', arm, true);
      const ok = await level.enable();
      if (!ok) {
        state.level = false;
        persist();
      }
    };
    document.addEventListener('click', arm, true);
  }

  started = true;
  await openCamera(true);
  if (camera.delivers) showHint(MODE_HINT[state.mode] || '', 3500);
  setTimeout(startEngine, 1200);
  registerOffline().then(() => checkForUpdate());
}

// The gallery and the settings close themselves; after that, restart what they paused.
function backToFinder() {
  startLoops();
  checkUse();
  reviveCamera(300);
}
// Their own listeners come after these, hence the detour.
$('galclose').addEventListener('click', () => setTimeout(backToFinder, 0));
$('setclose').addEventListener('click', () =>
  setTimeout(() => {
    renderTop();
    renderZoom();
    updateInfo();
    backToFinder();
  }, 0)
);

// ---------------------------------------------------------------------------------------------
// Offline use and updates.
//
// A service worker keeps a copy of the app's own files on the phone, so the app starts with no
// connection (and starts instantly with one). The price of starting from a stored copy is that a new
// build is not picked up by a plain reload, so the app asks the site which build is current (a tiny
// same-origin request) and, when it is behind, offers to switch: the new build is downloaded in full
// first, and only then swapped in.

let swReg = null;
let updateChecked = 0;
let updateRev = null;

async function registerOffline() {
  if (!('serviceWorker' in navigator)) {
    log('offline: service workers are not available here');
    return;
  }
  try {
    swReg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    const first = !navigator.serviceWorker.controller;
    await withTimeout(navigator.serviceWorker.ready, 180000, 'Storing the app'); // it never settles when the first installation fails
    // "Ready" can arrive a moment before the worker has actually taken charge of this page.
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 4000);
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
    }
    const st = await offlineStatus();
    log('offline', st);
    if (first && st && st.core) toast('Ready to work offline', 2600);
  } catch (e) {
    log('offline: not enabled', e);
  }
}

/** What the service worker has stored: { rev, core, extra, extraTotal }, or null without one. */
function offlineStatus() {
  const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!sw) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 1500);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data && typeof e.data === 'object' ? e.data : null);
    };
    sw.postMessage({ type: 'status' }, [channel.port2]);
  });
}

async function checkForUpdate(force = false) {
  const mine = document.body.dataset.rev;
  if (!mine || (!force && Date.now() - updateChecked < 5 * 60 * 1000)) return;
  updateChecked = Date.now();
  try {
    const res = await fetch('version.json?t=' + Date.now(), { cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (!res.ok) return;
    const info = await res.json();
    const rev = info && info.rev;
    if (typeof rev !== 'string' || !/^[0-9a-f]{8,40}$/.test(rev) || rev === mine) return; // the reply is untrusted input
    updateRev = rev;
    $('update').hidden = false;
    log('update available', rev);
    if (swReg) swReg.update().catch(() => {}); // start downloading it now, in the background
  } catch {
    /* offline or not published yet: nothing to do */
  }
}

/** Resolves with the downloaded-and-waiting new worker, or null. */
function waitingWorker(reg, ms) {
  return new Promise((resolve) => {
    if (reg.waiting) return resolve(reg.waiting);
    let done = false;
    const finish = (w) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reg.removeEventListener('updatefound', watch);
      resolve(w);
    };
    const timer = setTimeout(() => finish(reg.waiting || null), ms);
    const watch = () => {
      const w = reg.installing;
      if (!w) return finish(reg.waiting || null);
      w.addEventListener('statechange', () => {
        if (w.state === 'installed') finish(reg.waiting || w);
        else if (w.state === 'redundant') finish(null);
      });
    };
    reg.addEventListener('updatefound', watch);
    if (reg.installing) watch();
  });
}

const QUIET_MS = 20000;

/**
 * A reload ends whatever is running, and every control goes on working during an update. So each step that cannot be
 * taken back waits here until nothing is being captured, developed or written. Throws when that takes too long: then the
 * update has to wait for another tap.
 * @param {number} agreed so many captures are only in memory and may be lost: the user was asked
 */
async function quiet(agreed) {
  const end = performance.now() + QUIET_MS;
  const tapped = () => tapWaiting && performance.now() - tapWaiting < 4000; // that photo is still to be taken, see openCamera()
  while (capturing() || pressed || tapped() || darkroom.pending > 0 || store.status().pendingWrites > 0) {
    if (performance.now() > end) throw new Error('something is still running');
    await sleep(100);
  }
  if (store.status().memOnly > agreed) throw new Error('there is a new capture that is only in memory');
}

/** Switch to the new build through the service worker. False when that route is not available. */
async function swapBuild(agreed) {
  const reg = swReg || (navigator.serviceWorker && (await navigator.serviceWorker.getRegistration()));
  if (!reg || !navigator.serviceWorker.controller) return false;
  const stored = await offlineStatus();
  if (stored && stored.rev !== document.body.dataset.rev) return true; // in charge already: another tab has switched
  try {
    await withTimeout(reg.update(), 8000, 'Update check');
  } catch (e) {
    log('update check', e);
  }
  const next = await waitingWorker(reg, 20000);
  if (!next) return false;
  await quiet(agreed); // the switch deletes the files of the build that still runs here
  const swapped = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  next.postMessage({ type: 'activate' });
  try {
    await withTimeout(swapped, 8000, 'Switching');
  } catch (e) {
    log('update switch', e);
    return false;
  }
  return true;
}

/** Load the app again in its new build. Comes back when that is not possible now. */
async function update() {
  await quiet(Infinity);
  const agreed = store.status().memOnly;
  if (agreed && !(await ask('Captures that are only in memory will be lost on reload. Reload anyway?', 'Reload', 'Not now', true))) return;
  let url = location.pathname; // the new worker serves the new build
  let old = null;
  if (!(await swapBuild(agreed))) {
    // No worker in charge (or it would not switch): take it out of the way and load from the site.
    old = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
    if (old && navigator.serviceWorker.controller && !old.waiting) {
      // The new build could not be stored in full (yet). The one in use is complete, so keep it.
      toast(old.installing ? 'The update is still downloading. Try again in a moment.' : 'The update is not complete on the server yet. Try again in a few minutes.', 4500);
      return;
    }
    url += '?v=' + encodeURIComponent(updateRev);
  }
  await quiet(agreed);
  busy = true; // nothing may start any more: the page is about to go
  try {
    if (old) await withTimeout(old.unregister(), 3000, 'Unregistering').catch((e) => log('unregister', e));
    location.replace(url);
    await sleep(10000); // the page is long gone by then, unless the site does not answer
    window.stop();
  } finally {
    busy = false;
  }
}

$('update').addEventListener('click', async () => {
  const btn = $('update');
  if (!updateRev || btn.disabled) return;
  if (navigator.onLine === false) {
    toast('You are offline. The update installs when you are back online.', 3500);
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Updating\u2026';
  await update().catch((e) => {
    log('update', e);
    if (!session) toast('Something is still being captured or saved. Tap again in a moment.', 3500);
  });
  // Still here, so not now. What has been downloaded stays: the next tap is quick.
  btn.disabled = false;
  btn.textContent = 'Update ready \u00b7 tap to reload';
});

// Handle for debugging from the browser's Web Inspector and for the automated tests.
window.__cam = {
  app,
  state,
  camera,
  store,
  rescue,
  darkroom,
  lookout,
  engine,
  portraits,
  subjectTap,
  get session() {
    return session;
  },
  get live() {
    return fxRun;
  },
  get busy() {
    return busy;
  },
  get jobs() {
    return darkroom.pending;
  },
  use,
  checkUse,
  checkForUpdate: () => checkForUpdate(true),
};

init().catch((e) => {
  log('start', e);
  showStart(e);
});
