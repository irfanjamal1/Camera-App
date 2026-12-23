// Settings sheet. It is complete in the same moment as the tap; what has to be asked for (lenses, storage,
// offline copy, diagnostics) says so and is filled in when the answer is there.

import { $, el, fmtBytes, frames, getLog, getPerf, isStandalone, errText, withTimeout } from './util.js';
import { switchRow, segRow, toast, ask } from './dom.js';
import * as store from './store.js';
import { hevcRecordingSupported, recorderAvailable } from './rec.js';
import { webCodecsAvailable } from './mp4.js';
import { systemStillSupported } from './sysstill.js';
import { segmentationSupported } from './seg.js';
import { Level } from './level.js';
import { Engine } from './engine.js';
import { gpuInfo, encoderInfo, viewfinderRate } from './health.js';

let app = null;
let opening = 0; // counts openings, so that an answer that comes after closing is dropped
let lenses = []; // as listed the last time: right at once when the sheet opens again

export function initSettings(appRef) {
  app = appRef;
  $('setclose').addEventListener('click', closeSettings, true); // before main.js, which restarts what the sheet had paused
}

export const settingsOpen = () => !$('settings').hidden;

export function closeSettings() {
  opening++;
  $('settings').hidden = true;
  $('setbody').textContent = '';
}

function group(title, ...rows) {
  const g = el('div', { class: 'group' }, rows.filter(Boolean));
  return [el('h3', { text: title }), g];
}

function infoRow(label, value) {
  return el('div', { class: 'row' }, el('span', { class: 'lbl', text: label }), el('span', { class: 'sub', text: value }));
}

/** The answer, or `otherwise` when there is none within three seconds. */
const soon = (promise, otherwise) => withTimeout(promise, 3000).catch(() => otherwise);

export async function diagnostics() {
  const cam = app.camera;
  const v = cam.video;
  let settings = {};
  try {
    settings = cam.track ? cam.track.getSettings() : {};
  } catch {
    /* ignore */
  }
  const now = [
    'build: ' + (document.body.dataset.build || '?'),
    'ua: ' + navigator.userAgent,
    'standalone: ' + isStandalone() + '  screen: ' + innerWidth + 'x' + innerHeight + ' @' + devicePixelRatio,
    'mode: ' + app.state.mode + '  facing: ' + app.state.facing,
    'camera: ' + (cam.label || '(none)') + (cam.front ? ' [front]' : ''),
    'frame: ' + v.videoWidth + 'x' + v.videoHeight + '  settings: ' + (settings.width || '?') + 'x' + (settings.height || '?') + ' @' + (settings.frameRate ? Math.round(settings.frameRate) : '?'),
    'requested: ' + (cam.req ? cam.req.width + 'x' + cam.req.height + ' @' + cam.req.fps : '-'),
    'caps: w<=' + (cam.caps.width && cam.caps.width.max) + ' h<=' + (cam.caps.height && cam.caps.height.max) + ' fps<=' + (cam.caps.frameRate && Math.round(cam.caps.frameRate.max)),
    'zoom: ' + (cam.caps.zoom ? cam.caps.zoom.min + '-' + cam.caps.zoom.max : 'software') + ' now ' + Number(cam.zoom).toFixed(2),
    'torch: ' + !!cam.caps.torch + '  wb: ' + (cam.caps.whiteBalanceMode || []).join(','),
  ];
  const [u, off, encoders, fps] = await Promise.all([
    soon(store.usage(), {}),
    soon(app.offlineStatus(), null),
    soon(encoderInfo(), 'no answer'),
    cam.live ? soon(viewfinderRate(v), 0) : 0,
  ]);
  const st = store.status();
  const lines = [
    ...now,
    'viewfinder: ' + fps.toFixed(1) + ' new pictures a second',
    'features: recorder=' + recorderAvailable() + ' hevc=' + hevcRecordingSupported() + ' webcodecs=' + webCodecsAvailable() + ' imageCapture=' + systemStillSupported() + ' wasm=' + segmentationSupported() + ' share=' + (typeof navigator.share === 'function') + ' wakeLock=' + ('wakeLock' in navigator),
    'graphics: ' + gpuInfo(),
    'encoders: ' + encoders,
    'longest stall after the last captures (ms): ' + (app.stalls.last.join(', ') || 'no capture yet'),
    'photo engine: ' + (app.engine.ready ? 'on' : 'off (' + app.engine.why + ')') + '  gamma=' + app.engine.gamma.toFixed(2) + '  strikes=' + app.engine.strikes + '  restarts=' + app.engine.restarts,
    'storage: ' + (u.used != null ? fmtBytes(u.used) + ' of ' + fmtBytes(u.quota) : 'n/a'),
    'offline: ' + (off ? 'rev=' + off.rev + ' core=' + off.core + ' extra=' + off.extra + '/' + off.extraTotal : 'no service worker in control'),
    'gallery store: ' + st.mode + (st.reason ? ' (' + st.reason + ')' : '') + '  open=' + st.openMs + 'ms  lastWrite=' + st.lastWriteMs + 'ms  writing=' + st.pendingWrites + '  inMemory=' + st.inMemory,
    '--- timings (ms) ---',
    ...getPerf(),
    '--- log ---',
    ...getLog().slice(-40),
  ];
  return lines.join('\n');
}

export function openSettings() {
  if (settingsOpen()) return; // the second of two quick taps
  const mine = ++opening;
  const gone = () => mine !== opening;
  const s = app.state;
  const cam = app.camera;
  const body = $('setbody');
  body.textContent = '';
  $('settings').hidden = false;
  body.append(el('p', { class: 'version', text: 'Camera ' + (document.body.dataset.build || '') }));

  // --- Camera -------------------------------------------------------------------------------
  const lens = el('select', { 'aria-label': 'Lens' });
  const listLenses = () => {
    const known = lenses.length || !s.deviceId ? lenses : [{ deviceId: s.deviceId, label: cam.label }];
    lens.replaceChildren(...[{ deviceId: '', label: 'Automatic' }, ...known].map((d) => el('option', { value: d.deviceId, text: d.label || 'Camera' })));
    lens.value = known.some((d) => d.deviceId === s.deviceId) ? s.deviceId : '';
  };
  listLenses();
  soon(cam.devices(), lenses).then((list) => {
    const same = list.length === lenses.length && list.every((d, i) => d.deviceId === lenses[i].deviceId && d.label === lenses[i].label);
    lenses = list;
    if (!same && !gone()) listLenses();
  });
  lens.addEventListener('change', () => app.set('deviceId', lens.value));
  const lensRow = el(
    'label', // a tap on the text reaches the list as well
    { class: 'row' },
    el('span', { class: 'lbl' }, 'Lens', el('span', { class: 'sub', text: 'Automatic lets iOS switch lenses as you zoom (0.5\u00d7, 1\u00d7, telephoto)' })),
    lens
  );

  body.append(
    ...group(
      'Camera',
      lensRow,
      switchRow('Mirror front camera', 'Save selfies the way the preview shows them', s.mirrorFront, (v) => app.set('mirrorFront', v)),
      switchRow('Grid', null, s.grid, (v) => app.set('grid', v)),
      Level.supported()
        ? switchRow('Level', 'Needs motion-sensor access; iOS asks once per launch', s.level, (v) => app.setLevel(v))
        : null,
      switchRow('Scan QR codes', 'In Photo mode', s.qr, (v) => app.set('qr', v)),
      cam.canLockWb ? switchRow('Lock white balance', 'Keeps colours from shifting between shots', s.wbLock, (v) => app.set('wbLock', v)) : null
    )
  );

  // --- Photo --------------------------------------------------------------------------------
  body.append(
    ...group(
      'Photo',
      Engine.supported ? switchRow('Enhance photos', 'Takes a few frames and merges them: less noise, more detail in dark parts', s.enhance, (v) => app.set('enhance', v)) : null,
      segRow('JPEG quality', null, [[0.85, 'Smaller'], [0.92, 'High'], [0.98, 'Max']], s.jpegQ, (v) => app.set('jpegQ', v)),
      systemStillSupported()
        ? switchRow(
            'System photo pipeline',
            'Experimental. Uses the iOS still camera (real flash, less noise). Falls back to the live view if the result cannot be verified.',
            s.sysStill,
            (v) => app.set('sysStill', v)
          )
        : null
    )
  );

  // --- Video --------------------------------------------------------------------------------
  const resOptions = app.videoResOptions();
  const fpsOptions = app.videoFpsOptions();
  body.append(
    ...group(
      'Video',
      segRow('Resolution', null, resOptions.map((r) => [r, r === '2160' ? '4K' : r === '1080' ? '1080p' : '720p']), app.videoResNow(), (v) => app.set('videoRes', v)),
      segRow('Frame rate', null, fpsOptions.map((f) => [f, String(f)]), s.videoFps, (v) => app.set('videoFps', v)),
      hevcRecordingSupported()
        ? segRow('Format', 'High Efficiency files are about 40% smaller', [[false, 'H.264'], [true, 'HEVC']], s.hevc, (v) => app.set('hevc', v))
        : null,
      switchRow('Record sound', null, s.audio, (v) => app.set('audio', v))
    )
  );

  // --- Time-lapse / Slo-mo ------------------------------------------------------------------
  body.append(
    ...group(
      'Time-lapse and slo-mo',
      segRow('Time-lapse frame every', null, [[500, '0.5s'], [1000, '1s'], [2000, '2s'], [5000, '5s']], s.lapseInterval, (v) => app.set('lapseInterval', v)),
      segRow('Slo-mo speed', 'Frames in between are blended: iOS does not give web pages 120/240 fps', [[2, '\u00bd\u00d7'], [4, '\u00bc\u00d7']], s.slomo, (v) => app.set('slomo', v))
    )
  );

  // --- Storage ------------------------------------------------------------------------------
  const say = (row, text) => (row.lastChild.textContent = text);
  const items = infoRow('In temporary gallery', 'Counting\u2026');
  const kept = infoRow('Kept in', '');
  const offline = infoRow('Works offline', 'Checking\u2026');
  const showStorage = async () => {
    let n = null;
    let used = null;
    const show = () => {
      if (n != null) say(items, n + (n === 1 ? ' item' : ' items') + (used != null ? ' \u00b7 ' + fmtBytes(used) + ' used' : ''));
      const st = store.status();
      kept.hidden = st.mode !== 'memory';
      say(kept, 'Memory only: storage is not responding (' + st.reason + ')');
    };
    show();
    soon(store.usage(), {}).then((u) => {
      used = u.used;
      show();
    });
    n = await store.count().catch(() => 0); // has a time limit of its own
    show();
  };
  const showOffline = (off) => {
    let text = 'Not set up yet. Open the app once with a connection.';
    if (!('serviceWorker' in navigator)) text = 'Not available in this browser';
    else if (off && off.core) text = off.extra >= off.extraTotal ? 'Ready. The whole app is stored on this device.' : 'Ready, except Portrait and Cinematic. Open both once with a connection.';
    say(offline, text);
  };
  showStorage();
  soon(app.offlineStatus(), null).then(showOffline);
  const wipe = el('button', { class: 'pill danger small', text: 'Delete all' });
  wipe.addEventListener('click', async () => {
    if (!(await ask('Delete all captures in the temporary gallery?', 'Delete all', 'Cancel', true))) return;
    try {
      await store.clear();
      toast('Gallery cleared');
    } catch (e) {
      toast('Could not delete everything: ' + errText(e) + '. Try again.', 4500);
    }
    app.refreshGalleryButton();
    showStorage();
  });
  body.append(
    ...group(
      'Storage and privacy',
      items,
      kept,
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'Auto-delete', el('span', { class: 'sub', text: 'Unsaved captures are removed after 24 hours' })), wipe),
      offline,
      infoRow('Network', 'Captures never leave this device. The only requests load this app\u2019s own files from this site.')
    )
  );

  // --- Diagnostics --------------------------------------------------------------------------
  const pre = el('pre', { class: 'diag' });
  const wait = el('span', { class: 'sub', text: 'Measuring\u2026' });
  const copy = el('button', { class: 'pill small', text: 'Copy', disabled: true });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      toast('Diagnostics copied');
    } catch {
      toast('Select the text to copy it');
    }
  });
  const [title, details] = group('Diagnostics', el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'Device and camera details', wait), copy));
  body.append(title, details);
  frames(2) // the sheet comes first
    .then(() => (gone() ? '' : diagnostics()))
    .catch((e) => 'Diagnostics failed: ' + errText(e))
    .then((text) => {
      if (gone()) return;
      pre.textContent = text;
      wait.remove();
      copy.disabled = false;
      details.append(pre);
    });
}
