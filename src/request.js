// What to ask the camera for. Shared by the app and by boot.js, which asks before the app is there.

const RES = { 720: [1280, 720], 1080: [1920, 1080], 2160: [3840, 2160] };

/** Size and frame rate a mode wants, in sensor (landscape) terms. */
export function streamSpec(state, mode = state.mode) {
  switch (mode) {
    case 'video': {
      const r = RES[state.videoRes] || RES[1080];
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
  else c.facingMode = { ideal: o.facing };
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

/** Set when the last start got its camera without a question on the screen. */
export const QUIET = 'cam.quiet';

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
