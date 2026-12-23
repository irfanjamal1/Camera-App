// What to ask the camera for. Shared by the app and by boot.js, which asks before the app is there.

const RES = { 720: [1280, 720], 1080: [1920, 1080], 2160: [3840, 2160] };

/** Size and frame rate a mode wants, in sensor (landscape) terms. */
export function streamSpec(state, mode = state.mode) {
  switch (mode) {
    case 'video': {
      // The front camera is recorded through a canvas of Full HD at most (startVideo in main.js). On an iPhone 11 the camera
      // was taken away after a second of 4K at 60, and nothing of the 4K would have been in the film.
      const r = RES[state.facing === 'user' ? Math.min(1080, state.videoRes) : state.videoRes] || RES[1080];
      return { width: r[0], height: r[1], fps: state.videoFps };
    }
    case 'cinematic':
      return { width: 1920, height: 1080, fps: 30 };
    case 'slomo':
      return { width: 1280, height: 720, fps: 60 };
    case 'lapse':
      return { width: 1920, height: 1080, fps: 30 };
    case 'pano':
      return { width: 1920, height: 1440, fps: 30 };
    case 'portrait': // 5 MP: at 12 MP an iPhone 11 lost its graphics process with every portrait, and the photo with it
      return { ...FRONT_SAFE, fps: 30 };
    default: // largest 4:3 stills format
      return state.facing === 'user' && frontIsRisky() ? { ...FRONT_SAFE, fps: 30 } : { width: 4032, height: 3024, fps: 30 };
  }
}

/** What this browser can tell a camera. */
export function supported() {
  try {
    return navigator.mediaDevices.getSupportedConstraints() || {};
  } catch {
    return {};
  }
}

/** Can a running camera change its size? From iOS 18 on (see camera.js), which is when "powerEfficient" appeared. */
export const canRetune = () => !!supported().powerEfficient;

/** "ideal" throughout: a camera that cannot do it gives the nearest it has instead of refusing. */
export const sizeConstraints = (o) => ({ width: { ideal: o.width }, height: { ideal: o.height }, frameRate: { ideal: o.fps } });

/** The complete request: which camera, size, frame rate and lens. */
export function constraints(o) {
  const c = sizeConstraints(o);
  // With the zoom in the request the first picture already comes from the right lens. Browsers that can also
  // pan and tilt treat this as a permission of its own; iOS does neither.
  const can = supported();
  if (o.zoom && o.zoom !== 1 && can.zoom && !can.pan) c.zoom = { ideal: o.zoom };
  if (o.deviceId) c.deviceId = { exact: o.deviceId };
  else {
    c.facingMode = { ideal: o.facing };
    // "ideal": an id that is not valid any more changes nothing, the system then chooses by itself.
    if (o.facing === 'environment' && rearCamera()) c.deviceId = { ideal: rearCamera() };
  }
  return c;
}

// ---------------------------------------------------------------------------------------------
// Notes kept across starts (localStorage; without it these helpers simply do nothing)

export function note(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* not available */
  }
}

export function noted(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const FORGET_MS = 30 * 86400000; // an app on the Home Screen is not told the version of iOS, so time has to do as well

/**
 * Does what was noted about trouble on this phone still count? Not after an update of the app or of iOS: both may have ended it.
 * @param {{build?: string, on?: string, at?: number} | null} mark on: browser it was noted in; at: when the last trouble was
 */
export const stillCounts = (mark, build) => !!mark && mark.build === build && (!mark.on || mark.on === navigator.userAgent) && !(mark.at && Math.abs(Date.now() - mark.at) > FORGET_MS);

/** Set when the last start got its camera without a question on the screen. */
export const QUIET = 'cam.quiet';

// Which rear camera "Automatic" means. WebKit gives points to every camera: one more for "Dual Wide" (zoom from 0.5) than
// for the ultra-wide lens alone, but one for the width and one for the height that a camera can deliver. On an iPhone 11
// the ultra-wide lens won when 4032x3024 was asked for. So the app looks for itself, once, and then asks for that camera.
const REAR = 'cam.rear';
export const FULL = 4032 * 3024; // the photo size asked for
let rear = null;

/** Id of the rear camera to ask for; '' as long as the choice is the system's. A new iOS version is looked at again. */
export function rearCamera() {
  if (rear == null) {
    const [id, ...browser] = (noted(REAR) || '').split(' ');
    rear = browser.join(' ') === navigator.userAgent ? id : '';
  }
  return rear;
}

/** @param {string} later what the next start asks for, if that is not the same ('' = it looks again) */
export function keepRear(id, later = id) {
  rear = id;
  note(REAR, later ? later + ' ' + navigator.userAgent : null);
}

// Names of the ultra-wide or the telephoto lens alone, as far as known: names are translated.
const ONE_LENS = /ultra|tele|t\u00e9l\u00e9|\u8d85\u5e7f|\u8d85\u5ee3|\u8d85\u5e83|\ucd08\uad11\uac01|\u671b\u9060|\u957f\u7126|\u9577\u7126|\ub9dd\uc6d0/i;

/**
 * The best rear camera of a list from enumerateDevices(); '' if the open one is not in it, so the list says nothing.
 * Zoom from below 1 is only there on cameras with the ultra-wide and the main lens; WebKit lists the one with three
 * lenses first. Without such a camera only a lens that is known to be the wrong one is replaced.
 */
export function bestRear(list, open) {
  const most = (range) => (range && range.max) || 0;
  const cams = [];
  for (const d of list) {
    let can = {};
    try {
      can = d.getCapabilities() || {};
    } catch {
      /* it does not say */
    }
    if ((can.facingMode || []).includes('environment')) cams.push({ id: d.deviceId, label: d.label || '', from: can.zoom ? can.zoom.min : 1, dots: most(can.width) * most(can.height) });
  }
  const now = cams.find((c) => c.id === open);
  if (!now) return '';
  const several = cams.find((c) => c.from < 1);
  if (several) {
    // Photos come first: the main lens alone with 4032x3024 is worth more than two lenses with half as many pixels, which is
    // what an iPhone 11 seems to have. More than three cameras mean a telephoto lens as well: there the lenses count for more.
    const main = cams.filter((c) => c.from >= 1 && !ONE_LENS.test(c.label)).reduce((a, b) => (a && a.label.length <= b.label.length ? a : b), null);
    return cams.length <= 3 && main && main.dots > several.dots * 1.2 ? main.id : several.id;
  }
  // Two cameras are the ultra-wide and the main lens ("Dual" comes with its two lenses, that makes three).
  if (cams.length !== 2 && !ONE_LENS.test(now.label)) return open;
  // The main lens is just "Back Camera", in every language; the names of the others say more.
  return cams.reduce((a, b) => (a.label.length < b.label.length ? a : b)).id;
}

// The front camera at full size can take the whole page down after a few seconds: WebKit bug 321307, iPhone 17 Pro,
// iOS 26.5 and 26.6; 2560x1920 is fine there. Nothing announces it, the page is simply loaded again. So a note
// is left while that size is in use, and if a new page finds a fresh one, the last page did not survive it.
// From then on the smaller size is used, until the browser is another one (an update may have fixed it).
const FRONT_SAFE = { width: 2560, height: 1920 };
const TRYING = 'cam.front.trying';
const RISKY = 'cam.front.risky';
const SURVIVED_MS = 15000; // the reported crash comes after about 5 s
const RELOAD_MS = 60000; // an older note is from somebody who closed the app
const page = String(performance.timeOrigin);
let watching = 0;

export function frontIsRisky() {
  const [who, at] = (noted(TRYING) || '').split(' ');
  if (who && who !== page) {
    note(TRYING, null);
    if (Math.abs(Date.now() - at) < RELOAD_MS) note(RISKY, navigator.userAgent);
  }
  return noted(RISKY) === navigator.userAgent;
}

/** Call with true when the front camera starts at a risky size, with false when it stops or changes. */
export function watchFront(on) {
  clearTimeout(watching);
  if (on) {
    note(TRYING, page + ' ' + Date.now());
    watching = setTimeout(() => note(TRYING, null), SURVIVED_MS);
  } else if ((noted(TRYING) || '').startsWith(page + ' ')) note(TRYING, null);
}

export const isFrontRisk = (o) => o.width * o.height > FRONT_SAFE.width * FRONT_SAFE.height && Math.abs(o.width / o.height - 4 / 3) < 0.01;
