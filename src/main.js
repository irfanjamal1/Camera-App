// Camera app: UI wiring and capture orchestration.

import { $, el, clamp, sleep, log, errText, fmtTime, nextFrame, FrameLoop, freeCanvas, canvasToBlob, makeCanvas } from './util.js';
import { icon, toast, initDialog, setBusy } from './dom.js';
import * as store from './store.js';
import * as settings from './settings.js';
import { MODES, MODE_LABEL } from './settings.js';
import { Camera } from './camera.js';
import { aspectValue, cropRect, grab, FILTERS, cssFilter, filterMatrix, applyMatrix, makeThumb, meanLuma, isIdentity } from './frame.js';
import { Recording, CanvasFeed, pickMime, videoBitrate, openMic, stopStream, recorderAvailable } from './rec.js';
import { webCodecsAvailable } from './mp4.js';
import { Lapse, SloMo, drawCover, fitDims } from './lapse.js';
import { loadSegmenter, portraitStill, LiveBlur, segmentationSupported } from './seg.js';
import { Pano } from './pano.js';
import { captureNight } from './night.js';
import { QrScanner, safeLink } from './qr.js';
import { Level } from './level.js';
import { systemStill, orient, systemStillSupported } from './sysstill.js';
import { initGallery, openGallery, galleryOpen } from './gallery.js';
import { initSettings, openSettings, settingsOpen } from './settingsui.js';

// ---------------------------------------------------------------------------------------------
// State

const video = $('v');
const finder = $('finder');
const fx = $('fx');
const state = settings.load();
const camera = new Camera(video, { onLost: () => onCameraLost(), onMute: () => reviveCamera(3000), onUnmute: () => (reviveTries = 0) });

let busy = false; // a capture is being taken / processed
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

const PHOTO_FAMILY = ['photo', 'portrait', 'night'];
const VIDEO_KIND = ['video', 'cinematic', 'slomo', 'lapse'];
const RES = { 720: [1280, 720], 1080: [1920, 1080], 2160: [3840, 2160] };
const F_STOPS = ['16', '11', '8', '5.6', '4.5', '4', '2.8', '2.2', '1.8', '1.4'];
const ZOOM_PRESETS = [0.5, 1, 2, 3, 5];

const isVideoKind = (m = state.mode) => VIDEO_KIND.includes(m);
const softZoom = () => (camera.hwZoom ? 1 : camera.zoom);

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

function streamSpec(mode = state.mode) {
  switch (mode) {
    case 'video': {
      const r = RES[state.videoRes] || RES[1080];
      return { width: r[0], height: r[1], fps: state.videoFps };
    }
    case 'cinematic':
      return { width: 1280, height: 720, fps: 30 };
    case 'slomo':
      return { width: 1280, height: 720, fps: 60 };
    case 'lapse':
      return { width: 1920, height: 1080, fps: 30 };
    case 'pano':
      return { width: 1920, height: 1440, fps: 30 };
    default:
      return { width: 4032, height: 3024, fps: 30 }; // largest 4:3 stills format
  }
}

function persist() {
  settings.save(state);
}

// ---------------------------------------------------------------------------------------------
// Camera lifecycle

let opened = { facing: null, deviceId: null };

async function openCamera(force = false) {
  const spec = streamSpec();
  const same =
    !force &&
    camera.live &&
    camera.req &&
    camera.req.width === spec.width &&
    camera.req.height === spec.height &&
    camera.req.fps === spec.fps &&
    opened.facing === state.facing &&
    opened.deviceId === state.deviceId;
  if (!same) {
    stopLoops();
    try {
      await camera.open({ facing: state.facing, deviceId: state.deviceId, ...spec, zoom: state.zoom });
    } catch (e) {
      if (e && e.message === 'Superseded') return false;
      log('open failed', e);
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
    if (state.wbLock && camera.canLockWb) camera.setWbLock(true);
  }
  hideStart();
  state.zoom = camera.zoom;
  persist();
  afterCameraReady();
  requestWake();
  // Opened while something else still holds the camera: look again shortly (less often each time).
  if (camera.track && camera.track.muted) reviveCamera(Math.min(30000, 3000 * 2 ** Math.min(reviveTries, 4)));
  return true;
}

function afterCameraReady() {
  // A choice the current camera cannot deliver (e.g. 4K or 60 fps on the front camera) is replaced
  // by what it can, so the controls always show what is really being recorded.
  const resOpts = videoResOptions();
  if (!resOpts.includes(state.videoRes)) state.videoRes = resOpts[resOpts.length - 1];
  if (!videoFpsOptions().includes(state.videoFps)) state.videoFps = 30;
  layout();
  applyPreview();
  renderTop();
  renderZoom();
  updateInfo();
  startLoops();
  if (isVideoKind() && state.torch && camera.hasTorch) camera.setTorch(true);
}

async function onCameraLost() {
  // iOS took the camera (phone call, another app, system camera sheet). Keep whatever was being
  // recorded, then reopen when we are visible.
  if (counting) counting.cancel();
  burstOn = false;
  if (session) await stopSession();
  // While hidden, or while the system capture sheet has the camera, reopening waits for the return.
  if (document.hidden || nativeOpen) return;
  setTimeout(() => {
    if (!document.hidden && !nativeOpen && !camera.live && !camera.opening) openCamera(true);
  }, 400);
}

/**
 * Make sure the camera is really delivering pictures when the viewfinder is on screen. iOS can leave
 * a stream muted or ended after an interruption (a call, Siri, the system capture sheet).
 */
function reviveCamera(delay = 0) {
  clearTimeout(reviveTimer);
  reviveTimer = setTimeout(() => {
    if (document.hidden || !started || camera.opening || nativeOpen) return;
    if (!$('start').hidden) return; // waiting for the user on the permission screen
    const t = camera.track;
    if (t && t.readyState === 'live' && !t.muted) {
      reviveTries = 0;
      return;
    }
    if (busy || session || galleryOpen() || settingsOpen()) {
      reviveCamera(1500); // not now: never pull the camera out from under a capture
      return;
    }
    reviveTries++;
    log('reviving camera', { try: reviveTries, state: t ? t.readyState : 'none', muted: !!(t && t.muted) });
    openCamera(true); // checks again by itself if the new stream is still interrupted
  }, delay);
}

function showStart(e) {
  const name = e && e.name;
  let msg;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    msg = 'Camera access is blocked. Allow the camera for this site (iOS Settings, or the "aA" menu in Safari), then tap the button.';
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
}

function hideStart() {
  $('start').hidden = true;
}

async function requestWake() {
  try {
    if ('wakeLock' in navigator && !document.hidden && (!wake || wake.released)) {
      wake = await navigator.wakeLock.request('screen');
    }
  } catch {
    /* not critical */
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
}

/** Preview transform (mirror for selfies, software zoom) and live colour filter. */
function applyPreview() {
  const z = PHOTO_FAMILY.includes(state.mode) ? softZoom() : 1;
  const mirrorVideo = camera.front;
  video.style.transform = (mirrorVideo ? 'scaleX(-1) ' : '') + (z > 1.001 ? 'scale(' + z.toFixed(3) + ')' : '');
  video.style.filter = state.mode === 'photo' ? cssFilter(state.filter, state.ev) : 'none';
  // Cinematic bakes the mirror into the recording when "Mirror front camera" is on.
  const baked = state.mode === 'cinematic' && camera.front && state.mirrorFront;
  fx.style.transform = camera.front && !baked ? 'scaleX(-1)' : '';
  $('gridlines').hidden = !state.grid;
  document.body.dataset.kind = isVideoKind() ? 'video' : 'photo';
  document.body.dataset.mode = state.mode;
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

function ctl(id, label, iconName, opts = {}) {
  const b = el('button', { class: 'ctl' + (opts.on ? ' on' : '') + (trayId === id ? ' open' : ''), 'aria-label': opts.aria || label, data: { id } });
  if (iconName) b.append(icon(iconName));
  if (label) b.append(el('span', { text: label }));
  if (opts.disabled) b.disabled = true;
  b.addEventListener('click', () => {
    if (session && !opts.duringSession) return;
    opts.tap();
  });
  return b;
}

function cycle(key, values) {
  const i = values.indexOf(state[key]);
  state[key] = values[(i + 1) % values.length];
  persist();
}

function renderTop() {
  const top = $('top');
  top.textContent = '';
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
        tap: () => toggleTray('filter'),
      }),
      ctl('ev', state.ev === 0 ? 'EV' : (state.ev > 0 ? '+' : '') + state.ev.toFixed(1), null, {
        on: state.ev !== 0,
        aria: 'Exposure',
        tap: () => toggleTray('ev'),
      })
    );
  }
  if (m === 'portrait' || m === 'cinematic') {
    items.push(
      ctl('depth', '\u0192/' + F_STOPS[state.depth - 1], null, { aria: 'Background blur', duringSession: true, tap: () => toggleTray('depth') })
    );
  }
  if (m === 'video') {
    const res = videoResOptions();
    const fps = videoFpsOptions();
    items.push(
      ctl('res', state.videoRes === '2160' ? '4K' : state.videoRes === '1080' ? 'HD' : '720p', null, {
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
  top.append(...items);
}

function videoResOptions() {
  const c = camera.caps || {};
  const mw = Math.max((c.width && c.width.max) || 0, (c.height && c.height.max) || 0);
  const mh = Math.min((c.width && c.width.max) || 0, (c.height && c.height.max) || 0);
  const out = ['720'];
  if (!mw || mw >= 1920) out.push('1080');
  if (mw >= 3840 && mh >= 2160) out.push('2160');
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
  document.querySelectorAll('.ctl.open').forEach((n) => n.classList.remove('open'));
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
    const chips = el('div', { class: 'chips' });
    for (const [key, f] of Object.entries(FILTERS)) {
      const c = el('button', { class: 'chip' + (state.filter === key ? ' on' : ''), text: f.label });
      c.addEventListener('click', () => {
        state.filter = key;
        persist();
        chips.querySelectorAll('.chip').forEach((n) => n.classList.toggle('on', n === c));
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
    const show = () => (label.textContent = 'Exposure ' + (state.ev > 0 ? '+' : '') + state.ev.toFixed(1));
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
    const show = () => (label.textContent = 'Background blur \u0192/' + F_STOPS[state.depth - 1]);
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
    const b = el('button', { class: 'zchip' + (on ? ' on' : ''), text: on ? zoomLabel(camera.zoom) : zoomLabel(p).replace('\u00d7', ''), 'aria-label': 'Zoom ' + p + 'x' });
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
    range.value = String(toPos(camera.zoom));
    range.addEventListener('input', () => setZoom(toZoom(Number(range.value)), true));
    range.addEventListener('change', () => renderZoom());
    box.append(range);
  }
}

function setZoom(z, fromSlider = false) {
  if (!zoomUsable()) return;
  state.zoom = camera.setZoom(z);
  persist();
  applyPreview();
  if (fromSlider) {
    const on = document.querySelector('.zchip.on');
    if (on) on.textContent = zoomLabel(camera.zoom);
  } else renderZoom();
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
    if (pinch.d > 8 && zoomUsable()) {
      state.zoom = camera.setZoom(pinch.z * (d / pinch.d));
      applyPreview();
      const on = document.querySelector('.zchip.on');
      if (on) on.textContent = zoomLabel(camera.zoom);
    }
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2 && pinch) {
    pinch = null;
    persist();
    renderZoom();
  }
}
finder.addEventListener('pointerup', endPointer);
finder.addEventListener('pointercancel', endPointer);
finder.addEventListener('pointerleave', endPointer);
finder.addEventListener('click', (e) => {
  if (trayId && !$('tray').contains(e.target)) closeTray();
});

// ---------------------------------------------------------------------------------------------
// Modes

function renderModes() {
  const nav = $('modes');
  nav.textContent = '';
  for (const m of MODES) {
    if (!modeAvailable(m)) continue;
    const b = el('button', { class: 'mode' + (m === state.mode ? ' on' : ''), text: MODE_LABEL[m], data: { mode: m } });
    b.addEventListener('click', () => setMode(m));
    nav.append(b);
  }
  centerMode(false);
}

function centerMode(smooth = true) {
  const on = $('modes').querySelector('.mode.on');
  if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
}

async function setMode(m) {
  if (m === state.mode || session || busy || counting) return;
  if (!modeAvailable(m)) return;
  closeTray();
  zoomSliderOpen = false;
  if (isVideoKind(state.mode) && !isVideoKind(m) && camera.torchOn) camera.setTorch(false);
  state.mode = m;
  persist();
  $('modes')
    .querySelectorAll('.mode')
    .forEach((n) => n.classList.toggle('on', n.dataset.mode === m));
  centerMode();
  stopLoops();
  applyPreview();
  renderTop();
  renderZoom();
  showHint(MODE_HINT[m] || '', 3500);
  await openCamera();
}

// ---------------------------------------------------------------------------------------------
// Background loops that depend on the mode (QR scanning, live portrait rendering)

const qr = new QrScanner(video, onQr);
let qrText = null;

function onQr(text) {
  qrText = text;
  const box = $('qr');
  if (!text || state.mode !== 'photo') {
    box.hidden = true;
    return;
  }
  const link = safeLink(text);
  $('qrtext').textContent = link ? link.hostname + (link.pathname.length > 1 ? link.pathname : '') : text.slice(0, 80);
  $('qropen').hidden = !link;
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

function startLoops() {
  if (galleryOpen() || settingsOpen()) return; // nothing to drive while a sheet covers the viewfinder
  if (state.mode === 'photo' && state.qr && camera.live) qr.start();
  else qr.stop();
  if ((state.mode === 'portrait' || state.mode === 'cinematic') && camera.live) startFx();
  else stopFx();
}

function stopLoops() {
  qr.stop();
  stopFx();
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
    fxRun.blur.dispose();
    fxRun = null;
  }
  fx.hidden = true;
}

async function startFx() {
  if (fxRun) return;
  const token = ++fxToken;
  let seg;
  try {
    showHint('Loading the on-device portrait engine\u2026');
    seg = await loadSegmenter();
  } catch (e) {
    log('segmenter load failed', e);
    if (token === fxToken) showHint('Background blur could not load: ' + errText(e), 5000);
    return;
  }
  if (token !== fxToken) return;
  showHint(state.mode === 'cinematic' ? 'Keeps the person sharp and blurs the background' : 'Works on people: keep the subject within about 2 m', 3500);
  const blur = new LiveBlur(seg);
  const ctx = fx.getContext('2d');
  const run = { blur, loop: null, locked: false, cost: 0 };
  run.loop = new FrameLoop(
    video,
    () => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;
      const began = performance.now();
      let crop;
      let dims;
      if (state.mode === 'cinematic') {
        if (run.locked) {
          // Recording: keep the canvas size fixed even if the phone is rotated.
          crop = cropRect(vw, vh, fx.width / fx.height, 1);
          dims = { w: fx.width, h: fx.height };
        } else {
          crop = { sx: 0, sy: 0, sw: vw, sh: vh };
          dims = fitDims(vw, vh, 1280);
        }
      } else {
        crop = cropRect(vw, vh, aspectValue(state.aspect, vh > vw), softZoom());
        dims = fitDims(crop.sw, crop.sh, 960);
      }
      if (fx.width !== dims.w || fx.height !== dims.h) {
        fx.width = dims.w;
        fx.height = dims.h;
        blur.reset();
      }
      const bake = state.mode === 'cinematic' && camera.front && state.mirrorFront;
      blur.render(ctx, fx.width, fx.height, video, crop, {
        mirror: bake,
        strength: state.depth,
        segEvery: state.mode === 'cinematic' ? 2 : 1,
      });
      // Say so when there is nobody to keep sharp (checked about once a second).
      if (blur.frame % 30 === 0 && blur.frame > 30) {
        if (!blur.active && !run.told) {
          run.told = true;
          showHint('No person in view, so nothing is blurred');
        } else if (blur.active && run.told) {
          run.told = false;
          showHint('');
        }
      }
      // Keep the controls responsive: if drawing a frame is expensive on this phone, draw fewer.
      run.cost = run.cost ? run.cost * 0.9 + (performance.now() - began) * 0.1 : performance.now() - began;
      if (!run.locked && blur.frame % 20 === 0) run.loop.maxFps = fxRate(run.cost);
    },
    { maxFps: 30 }
  ).start();
  fxRun = run;
  fx.hidden = false;
}

// ---------------------------------------------------------------------------------------------
// Saving

async function refreshGalleryButton() {
  const btn = $('gal');
  try {
    const [n, last] = await Promise.all([store.count(), store.latest()]);
    $('galcount').textContent = n ? String(n) : '';
    if (refreshGalleryButton.url) URL.revokeObjectURL(refreshGalleryButton.url);
    refreshGalleryButton.url = null;
    const thumb = last && store.thumbOf(last);
    if (thumb) {
      refreshGalleryButton.url = URL.createObjectURL(thumb);
      btn.style.backgroundImage = 'url("' + refreshGalleryButton.url + '")';
    } else btn.style.backgroundImage = '';
  } catch (e) {
    log('gallery button', e);
  }
}

async function saveImageCanvas(canvas, mode) {
  const blob = await canvasToBlob(canvas, 'image/jpeg', state.jpegQ);
  const thumb = await makeThumb(canvas, canvas.width, canvas.height);
  await store.add({ type: 'image', blob, thumb, created: Date.now(), w: canvas.width, h: canvas.height, mode, size: blob.size });
  refreshGalleryButton();
}

async function saveVideoBlob(blob, meta) {
  if (!blob || blob.size < 800) throw new Error('The recording came out empty');
  await store.add({
    type: 'video',
    blob,
    thumb: meta.thumb || null,
    created: Date.now(),
    w: meta.w || 0,
    h: meta.h || 0,
    duration: Math.round(meta.duration || 0),
    mode: meta.mode,
    size: blob.size,
  });
  refreshGalleryButton();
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

/** Light the scene for a still when the flash setting calls for it. Returns a function that turns it off. */
async function flashOn(burst) {
  if (burst || state.flash === 'off') return null;
  if (state.flash === 'auto' && meanLuma(video) > 52) return null;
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

async function grabStill(burst = false, readback = false) {
  const p = frameParams();
  const off = await flashOn(burst);
  let canvas;
  try {
    if (off) await nextFrame(video, 200);
    canvas = grab(video, p.vw, p.vh, { ar: p.ar, zoom: p.zoom, mirror: p.mirror, readback });
  } finally {
    if (off) await off();
  }
  blink();
  return canvas;
}

async function shootPhoto(burst = false) {
  const matrix = filterMatrix(state.filter, state.ev);

  // Experimental path: iOS still pipeline, verified against the live view.
  if (!burst && state.sysStill && systemStillSupported()) {
    const p = frameParams();
    const sys = await systemStill({ camera, video, flash: state.flash });
    if (sys) {
      blink();
      try {
        const swap = sys.t.rot === 90 || sys.t.rot === 270;
        const ow = swap ? sys.h : sys.w;
        const oh = swap ? sys.w : sys.h;
        const untouched =
          sys.t.rot === 0 && !sys.t.flip && !p.mirror && p.zoom === 1 && isIdentity(matrix) && Math.abs(ow / oh - p.ar) < 0.012;
        if (untouched) {
          const thumb = await makeThumb(sys.img, sys.w, sys.h);
          await store.add({ type: 'image', blob: sys.blob, thumb, created: Date.now(), w: sys.w, h: sys.h, mode: 'photo', size: sys.blob.size });
          refreshGalleryButton();
          return;
        }
        const oriented = orient(sys.img, sys.w, sys.h, sys.t);
        const canvas = grab(oriented, ow, oh, { ar: p.ar, zoom: p.zoom, mirror: p.mirror, readback: !isIdentity(matrix) });
        freeCanvas(oriented);
        applyMatrix(canvas, matrix);
        await saveImageCanvas(canvas, 'photo');
        freeCanvas(canvas);
        return;
      } finally {
        sys.release();
      }
    }
    // Not verifiable: fall through to the live-view capture.
  }

  const canvas = await grabStill(burst, !isIdentity(matrix));
  try {
    applyMatrix(canvas, matrix);
    await saveImageCanvas(canvas, burst ? 'burst' : 'photo');
  } finally {
    freeCanvas(canvas);
  }
}

async function shootPortrait() {
  const canvas = await grabStill(false);
  try {
    setBusy('Blurring background\u2026');
    await sleep(30); // let the overlay paint before the heavy work
    const r = await portraitStill(canvas, state.depth);
    log('portrait', { coverage: +r.coverage.toFixed(3), applied: r.applied });
    if (!r.applied) toast('No person found, so the photo was saved without blur', 3600);
    await saveImageCanvas(canvas, 'portrait');
  } finally {
    freeCanvas(canvas);
  }
}

async function shootNight() {
  const p = frameParams();
  setBusy('Hold still\u2026');
  const { canvas, used } = await captureNight({
    video,
    camera,
    ar: p.ar,
    zoom: p.zoom,
    mirror: p.mirror,
    count: 10,
    restoreFps: streamSpec().fps,
    onProgress: (done, total) => ($('busytext').textContent = 'Hold still\u2026 ' + done + '/' + total),
  });
  blink();
  try {
    setBusy('Processing\u2026');
    await sleep(20);
    await saveImageCanvas(canvas, 'night');
    log('night saved', { used });
  } finally {
    freeCanvas(canvas);
  }
}

async function guarded(fn) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  try {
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
  if (busy || session || counting || state.mode !== 'photo' || !camera.live) return;
  burstOn = true;
  busy = true;
  let n = 0;
  const info = $('info');
  try {
    while (burstOn && n < 60) {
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

async function stopSession() {
  if (!session) return;
  const s = session;
  if (s.stopping) return;
  s.stopping = true;
  setBusy(s.kind === 'pano' ? 'Stitching\u2026' : 'Saving\u2026');
  try {
    await s.stop();
  } catch (e) {
    log('session stop failed', e);
    toast(errText(e), 4000);
  } finally {
    session = null;
    setRecordingUi(false);
    setBusy(null);
    busy = false;
  }
}

async function posterThumb() {
  try {
    return await makeThumb(video, video.videoWidth, video.videoHeight);
  } catch {
    return null;
  }
}

async function micTrack() {
  if (!state.audio) return { stream: null, track: null };
  const stream = await openMic();
  if (!stream) {
    toast('Recording without sound (microphone not allowed)');
    return { stream: null, track: null };
  }
  return { stream, track: stream.getAudioTracks()[0] || null };
}

async function startVideo() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw) throw new Error('The camera is not ready yet');
  const thumb = await posterThumb();
  const mic = await micTrack();
  let fps = state.videoFps;
  try {
    fps = Math.round(camera.track.getSettings().frameRate) || fps;
  } catch {
    /* keep requested */
  }

  // Front camera: record a canvas we draw ourselves (orientation is then fixed in the pixels).
  let useCanvas = camera.front && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  let feed = null;
  let rec = null;
  let w = vw;
  let h = vh;

  const begin = () => {
    let videoTrack = camera.track;
    w = vw;
    h = vh;
    if (useCanvas) {
      const d = fitDims(vw, vh, 1920);
      const mirror = state.mirrorFront;
      feed = new CanvasFeed({ video, width: d.w, height: d.h, fps: Math.min(30, fps), draw: (ctx, W, H) => drawCover(ctx, video, W, H, mirror) });
      videoTrack = feed.start();
      w = d.w;
      h = d.h;
    }
    const mime = pickMime({ hevc: state.hevc, audio: !!mic.track });
    rec = new Recording({
      videoTrack,
      audioTrack: mic.track,
      mime,
      videoBits: videoBitrate(w, h, useCanvas ? Math.min(30, fps) : fps, state.hevc && mime.includes('hvc1')),
      onStall: () => {
        if (!useCanvas || !session || session.stopping) return;
        // The canvas path produced no data on this device: restart straight from the camera.
        log('canvas recording stalled; falling back to the camera track');
        try {
          rec.rec && rec.rec.state !== 'inactive' && rec.rec.stop();
        } catch {
          /* ignore */
        }
        feed.stop();
        feed = null;
        useCanvas = false;
        try {
          begin();
          t0 = performance.now();
          toast('Recording restarted: the first seconds were not captured', 4000);
        } catch (e) {
          log('fallback recorder failed', e);
          toast(errText(e), 4000);
          stopSession();
        }
      },
    }).start();
  };

  try {
    begin();
  } catch (e) {
    if (feed) feed.stop();
    stopStream(mic.stream);
    throw e;
  }

  let t0 = performance.now();
  session = {
    kind: 'video',
    hud: () => fmtTime((performance.now() - t0) / 1000),
    stop: async () => {
      const out = await rec.stop();
      if (feed) feed.stop();
      stopStream(mic.stream);
      await saveVideoBlob(out.blob, { thumb, duration: (performance.now() - t0) / 1000, w, h, mode: 'video' });
    },
  };
  setRecordingUi(true);
}

async function startCinematic() {
  if (!fxRun) throw new Error('Background blur is still loading');
  const thumb = await posterThumb();
  const mic = await micTrack();
  fxRun.locked = true;
  const run = fxRun;
  const stream = fx.captureStream(30);
  const videoTrack = stream.getVideoTracks()[0];
  const mime = pickMime({ hevc: false, audio: !!mic.track });
  let rec;
  try {
    rec = new Recording({ videoTrack, audioTrack: mic.track, mime, videoBits: videoBitrate(fx.width, fx.height, 30) }).start();
  } catch (e) {
    run.locked = false;
    stopStream(stream);
    stopStream(mic.stream);
    throw e;
  }
  const t0 = performance.now();
  const w = fx.width;
  const h = fx.height;
  session = {
    kind: 'cinematic',
    hud: () => fmtTime((performance.now() - t0) / 1000),
    stop: async () => {
      const out = await rec.stop();
      run.locked = false;
      stopStream(stream);
      stopStream(mic.stream);
      await saveVideoBlob(out.blob, { thumb, duration: (performance.now() - t0) / 1000, w, h, mode: 'cinematic' });
    },
  };
  setRecordingUi(true);
}

async function startSloMo() {
  const thumb = await posterThumb();
  const slo = new SloMo({
    video,
    factor: state.slomo,
    mirror: camera.front && state.mirrorFront,
    onLimit: () => {
      toast('Slo-mo clips are limited to 20 seconds');
      stopSession();
    },
  });
  await slo.start();
  session = {
    kind: 'slomo',
    hud: () => fmtTime(slo.seconds) + ' \u2192 ' + fmtTime(slo.seconds * state.slomo),
    stop: async () => {
      const out = await slo.stop();
      log('slomo', { sourceFps: Math.round(out.sourceFps), blended: out.blended, frames: out.frames });
      await saveVideoBlob(out.blob, { thumb, duration: out.duration, w: out.w, h: out.h, mode: 'slomo' });
    },
  };
  setRecordingUi(true);
}

async function startLapse() {
  const thumb = await posterThumb();
  const lapse = new Lapse({
    video,
    interval: state.lapseInterval,
    mirror: camera.front && state.mirrorFront,
    onLimit: () => {
      toast('Time-lapse reached its 2-minute maximum');
      stopSession();
    },
  });
  await lapse.start();
  session = {
    kind: 'lapse',
    hud: () => fmtTime(lapse.seconds) + ' \u2192 ' + fmtTime(lapse.frames / 30),
    stop: async () => {
      const out = await lapse.stop();
      await saveVideoBlob(out.blob, { thumb, duration: out.duration, w: out.w, h: out.h, mode: 'lapse' });
    },
  };
  setRecordingUi(true);
}

async function startPano() {
  const prev = $('panoprev');
  const pctx = prev.getContext('2d');
  pctx.clearRect(0, 0, prev.width, prev.height);
  if (camera.canLockWb) camera.setWbLock(true); // steadier colour across the sweep
  const pano = new Pano(video, {
    onWarn: (m) => showHint(m, 2200),
    onAutoStop: (why) => {
      if (why === 'full') toast('Panorama complete');
      stopSession();
    },
    onProgress: (p) => {
      // Miniature of what has been stitched so far.
      const full = pano.canvas;
      if (!full) return;
      pctx.clearRect(0, 0, prev.width, prev.height);
      const scale = prev.height / pano.H;
      const wDraw = Math.min(prev.width, (p.x1 - p.x0) * scale);
      const dx = p.dir > 0 ? 0 : prev.width - wDraw;
      pctx.drawImage(full, p.x0, 0, p.x1 - p.x0, pano.H, dx, 0, wDraw, prev.height);
      $('panoline').style.transform = 'translateY(' + clamp(p.drift * prev.height * 0.9, -30, 30).toFixed(1) + 'px)';
    },
  });
  pano.start();
  $('panobar').hidden = false;
  showHint('Move slowly and steadily to one side. Tap the shutter to finish.', 4000);
  session = {
    kind: 'pano',
    stop: async () => {
      const canvas = pano.stop();
      $('panobar').hidden = true;
      $('panoline').style.transform = '';
      if (camera.canLockWb && !state.wbLock) camera.setWbLock(false);
      if (!canvas) {
        toast('Move the phone sideways while capturing to make a panorama', 3600);
        return;
      }
      try {
        await saveImageCanvas(canvas, 'pano');
      } finally {
        freeCanvas(canvas);
      }
    },
  };
  setRecordingUi(true);
}

// Photo while recording a video.
$('still').addEventListener('click', async () => {
  if (!session || busy) return;
  try {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let canvas;
    if (session.kind === 'cinematic' && !fx.hidden) {
      canvas = makeCanvas(fx.width, fx.height);
      canvas.getContext('2d', { alpha: false }).drawImage(fx, 0, 0);
    } else {
      canvas = grab(video, vw, vh, { mirror: camera.front && state.mirrorFront });
    }
    blink();
    await saveImageCanvas(canvas, 'photo');
    freeCanvas(canvas);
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

async function importNative(file) {
  if (!file) return;
  const isImage = /^image\//.test(file.type);
  const isVideo = /^video\//.test(file.type);
  if (!isImage && !isVideo) {
    toast('That file type is not supported');
    return;
  }
  setBusy('Importing\u2026');
  const url = URL.createObjectURL(file);
  try {
    const blob = file.slice(0, file.size, file.type); // drop the file name
    if (isImage) {
      const img = await loadImage(url);
      const thumb = await makeThumb(img, img.naturalWidth, img.naturalHeight);
      await store.add({ type: 'image', blob, thumb, created: Date.now(), w: img.naturalWidth, h: img.naturalHeight, mode: 'native', size: blob.size });
    } else {
      const meta = await videoPoster(url);
      await store.add({ type: 'video', blob, thumb: meta.thumb, created: Date.now(), w: meta.w, h: meta.h, duration: Math.round(meta.duration), mode: 'native', size: blob.size });
    }
    refreshGalleryButton();
    toast('Added to the gallery');
  } catch (e) {
    log('import', e);
    toast('Could not import: ' + errText(e));
  } finally {
    URL.revokeObjectURL(url);
    setBusy(null);
  }
}

for (const id of ['pickphoto', 'pickvideo']) {
  const input = $(id);
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.value = '';
    await importNative(file);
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
    await stopSession();
    return;
  }
  if (busy) return;
  if (state.mode === 'native') {
    openNative();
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
  try {
    if (state.mode === 'video') await startVideo();
    else if (state.mode === 'cinematic') await startCinematic();
    else if (state.mode === 'slomo') await startSloMo();
    else if (state.mode === 'lapse') await startLapse();
    else if (state.mode === 'pano') await startPano();
  } catch (e) {
    log('start failed', e);
    toast(errText(e), 4000);
    session = null;
    setRecordingUi(false);
  } finally {
    busy = false;
  }
}

const shutter = $('shutter');
let pressed = false;
let holdTimer = 0;
shutter.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  pressed = true;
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
shutter.addEventListener('pointerup', () => {
  if (!pressed) return;
  pressed = false;
  clearTimeout(holdTimer);
  if (burstOn) {
    burstOn = false;
    return;
  }
  // The system capture sheet may only be opened from a click, so that mode waits for the click event.
  if (state.mode === 'native' && !session && !counting) return;
  onShutter();
});
shutter.addEventListener('pointercancel', () => {
  pressed = false;
  clearTimeout(holdTimer);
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
    default:
      break;
  }
}

// ---------------------------------------------------------------------------------------------
// App lifecycle

async function pauseApp() {
  if (counting) counting.cancel();
  burstOn = false;
  if (session) await stopSession();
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
      else if (started && !camera.live && !camera.opening) await openCamera(true);
    })
    .catch((e) => log('lifecycle', e));
}
document.addEventListener('visibilitychange', syncLifecycle);
// iOS sometimes pauses the preview element after an interruption even though the camera is fine.
video.addEventListener('pause', () => {
  if (!document.hidden && camera.live && video.srcObject) video.play().catch(() => {});
});
window.addEventListener('pagehide', () => {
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

const app = {
  state,
  camera,
  set,
  setLevel,
  videoResOptions,
  videoFpsOptions,
  refreshGalleryButton,
};

async function init() {
  // Refuse to run inside someone else's frame (GitHub Pages cannot send a frame-ancestors header).
  if (window.top !== window.self) {
    document.body.textContent = 'This app cannot run inside another page.';
    return;
  }
  if (!modeAvailable(state.mode)) state.mode = 'photo';
  initDialog();
  initGallery({ onChange: refreshGalleryButton });
  initSettings(app);
  $('flip').append(icon('flip'));
  renderModes();
  renderTop();
  applyPreview();
  layout();
  store.requestPersistence();
  store
    .sweep()
    .catch((e) => log('sweep', e))
    .then(refreshGalleryButton);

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
  showHint(MODE_HINT[state.mode] || '', 3500);
}

// Close sheets when the gallery/settings close buttons are used: restart the loops they paused.
$('galclose').addEventListener('click', () => {
  startLoops();
  reviveCamera(300);
});
$('setclose').addEventListener('click', () => {
  renderTop();
  renderZoom();
  updateInfo();
  startLoops();
  reviveCamera(300);
});

// Handle for debugging from the browser's Web Inspector and for the automated tests.
window.__cam = { app, state, camera, store, get session() { return session; }, get busy() { return busy; } };

init();
