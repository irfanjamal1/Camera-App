// Settings sheet.

import { $, el, fmtBytes, getLog, getPerf, isStandalone } from './util.js';
import { switchRow, segRow, toast, ask } from './dom.js';
import * as store from './store.js';
import { hevcRecordingSupported, recorderAvailable } from './rec.js';
import { webCodecsAvailable } from './mp4.js';
import { systemStillSupported } from './sysstill.js';
import { segmentationSupported } from './seg.js';
import { Level } from './level.js';

let app = null;

export function initSettings(appRef) {
  app = appRef;
  $('setclose').addEventListener('click', closeSettings);
}

export const settingsOpen = () => !$('settings').hidden;

export function closeSettings() {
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

export async function diagnostics() {
  const cam = app.camera;
  const v = cam.video;
  let settings = {};
  try {
    settings = cam.track ? cam.track.getSettings() : {};
  } catch {
    /* ignore */
  }
  const u = await store.usage();
  const st = store.status();
  const off = await app.offlineStatus();
  const lines = [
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
    'features: recorder=' + recorderAvailable() + ' hevc=' + hevcRecordingSupported() + ' webcodecs=' + webCodecsAvailable() + ' imageCapture=' + systemStillSupported() + ' wasm=' + segmentationSupported() + ' share=' + (typeof navigator.share === 'function') + ' wakeLock=' + ('wakeLock' in navigator),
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

export async function openSettings() {
  const s = app.state;
  const cam = app.camera;
  const body = $('setbody');
  body.textContent = '';
  $('settings').hidden = false;
  body.append(el('p', { class: 'version', text: 'Camera ' + (document.body.dataset.build || '') }));

  // --- Camera -------------------------------------------------------------------------------
  const devices = await cam.devices();
  const lens = el('select', { 'aria-label': 'Lens' });
  lens.append(el('option', { value: '', text: 'Automatic' }));
  for (const d of devices) lens.append(el('option', { value: d.deviceId, text: d.label || 'Camera' }));
  lens.value = devices.some((d) => d.deviceId === s.deviceId) ? s.deviceId : '';
  lens.addEventListener('change', () => app.set('deviceId', lens.value));
  const lensRow = el(
    'div',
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
      segRow('Resolution', null, resOptions.map((r) => [r, r === '2160' ? '4K' : r === '1080' ? '1080p' : '720p']), s.videoRes, (v) => app.set('videoRes', v)),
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
  const u = await store.usage();
  let n = 0;
  try {
    n = await store.count();
  } catch {
    /* ignore */
  }
  const off = await app.offlineStatus();
  let offText = 'Not set up yet. Open the app once with a connection.';
  if (!('serviceWorker' in navigator)) offText = 'Not available in this browser';
  else if (off && off.core) offText = off.extra >= off.extraTotal ? 'Ready. The whole app is stored on this device.' : 'Ready, except Portrait and Cinematic (their engine is still downloading).';
  const wipe = el('button', { class: 'pill danger small', text: 'Delete all' });
  wipe.addEventListener('click', async () => {
    if (!(await ask('Delete all captures in the temporary gallery?', 'Delete all', 'Cancel', true))) return;
    await store.clear().catch(() => {});
    app.refreshGalleryButton();
    toast('Gallery cleared');
    openSettings();
  });
  body.append(
    ...group(
      'Storage and privacy',
      infoRow('In temporary gallery', n + (n === 1 ? ' item' : ' items') + (u.used != null ? ' \u00b7 ' + fmtBytes(u.used) + ' used' : '')),
      store.status().mode === 'memory' ? infoRow('Kept in', 'Memory only: storage is not responding (' + store.status().reason + ')') : null,
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'Auto-delete', el('span', { class: 'sub', text: 'Unsaved captures are removed after 24 hours' })), wipe),
      infoRow('Works offline', offText),
      infoRow('Network', 'Captures never leave this device. The only requests load this app\u2019s own files from this site.')
    )
  );

  // --- Diagnostics --------------------------------------------------------------------------
  const pre = el('pre', { class: 'diag', text: await diagnostics() });
  const copy = el('button', { class: 'pill small', text: 'Copy' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      toast('Diagnostics copied');
    } catch {
      toast('Select the text to copy it');
    }
  });
  body.append(
    ...group('Diagnostics', el('div', { class: 'row' }, el('span', { class: 'lbl', text: 'Device and camera details' }), copy), pre)
  );
}
