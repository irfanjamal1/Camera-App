// User settings. Persisted in localStorage (nothing sensitive: only UI preferences).

import { FILTERS } from './frame.js';

const KEY = 'cam.settings.v2';

export const DEFAULTS = Object.freeze({
  mode: 'photo',
  facing: 'environment', // 'environment' | 'user'
  deviceId: '', // '' = automatic lens selection by iOS
  zoom: 1,

  flash: 'off', // photo family: 'off' | 'auto' | 'on'
  torch: false, // video family
  timer: 0, // 0 | 3 | 5 | 10 seconds
  aspect: '4:3', // '4:3' | '16:9' | '1:1'
  filter: 'none',
  ev: 0, // -2..+2 (software exposure, photos)
  depth: 6, // 1..10 background blur strength (portrait / cinematic)

  grid: false,
  level: false,
  mirrorFront: false,
  qr: true,
  wbLock: false,
  sysStill: false, // experimental: iOS still pipeline (ImageCapture.takePhoto)
  enhance: true, // photos are merged from several frames (src/engine.js)
  jpegQ: 0.92,

  videoRes: '1080', // '720' | '1080' | '2160'
  videoFps: 30, // 24 | 30 | 60
  hevc: false,
  audio: true,

  lapseInterval: 500, // ms between frames
  slomo: 2, // 2 | 4
  nativeKind: 'photo', // 'photo' | 'video'
});

export const MODES = ['lapse', 'slomo', 'cinematic', 'video', 'photo', 'portrait', 'night', 'pano', 'native'];

export const MODE_LABEL = {
  lapse: 'TIME-LAPSE',
  slomo: 'SLO-MO',
  cinematic: 'CINEMATIC',
  video: 'VIDEO',
  photo: 'PHOTO',
  portrait: 'PORTRAIT',
  night: 'NIGHT',
  pano: 'PANO',
  native: 'SYSTEM',
};

const VALID = {
  mode: (v) => MODES.includes(v),
  facing: (v) => v === 'environment' || v === 'user',
  deviceId: (v) => typeof v === 'string' && v.length < 300,
  zoom: (v) => typeof v === 'number' && v >= 0.1 && v <= 30,
  flash: (v) => ['off', 'auto', 'on'].includes(v),
  torch: (v) => typeof v === 'boolean',
  timer: (v) => [0, 3, 5, 10].includes(v),
  aspect: (v) => ['4:3', '16:9', '1:1'].includes(v),
  filter: (v) => typeof v === 'string' && Object.prototype.hasOwnProperty.call(FILTERS, v),
  ev: (v) => typeof v === 'number' && v >= -2 && v <= 2,
  depth: (v) => typeof v === 'number' && v >= 1 && v <= 10,
  grid: (v) => typeof v === 'boolean',
  level: (v) => typeof v === 'boolean',
  mirrorFront: (v) => typeof v === 'boolean',
  qr: (v) => typeof v === 'boolean',
  wbLock: (v) => typeof v === 'boolean',
  sysStill: (v) => typeof v === 'boolean',
  enhance: (v) => typeof v === 'boolean',
  jpegQ: (v) => typeof v === 'number' && v >= 0.5 && v <= 1,
  videoRes: (v) => ['720', '1080', '2160'].includes(v),
  videoFps: (v) => [24, 30, 60].includes(v),
  hevc: (v) => typeof v === 'boolean',
  audio: (v) => typeof v === 'boolean',
  lapseInterval: (v) => [500, 1000, 2000, 5000].includes(v),
  slomo: (v) => v === 2 || v === 4,
  nativeKind: (v) => v === 'photo' || v === 'video',
};

/** Load settings, ignoring anything malformed (stored data is treated as untrusted). */
export function load() {
  const s = { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        for (const k of Object.keys(DEFAULTS)) {
          if (Object.prototype.hasOwnProperty.call(obj, k) && VALID[k] && VALID[k](obj[k])) s[k] = obj[k];
        }
      }
    }
  } catch {
    /* storage unavailable or corrupt: defaults */
  }
  // Never start with the light on.
  s.torch = false;
  return s;
}

let saveTimer = 0;
export function save(state) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const out = {};
      for (const k of Object.keys(DEFAULTS)) out[k] = state[k];
      localStorage.setItem(KEY, JSON.stringify(out));
    } catch {
      /* ignore */
    }
  }, 150);
}

export function reset() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
