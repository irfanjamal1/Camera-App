// Horizon level, from the device orientation sensor. iOS requires asking permission from a tap.

/**
 * Roll of the device around the axis pointing out of the screen, in degrees, relative to how the
 * page is currently rotated. 0 = level. Positive = the device is turned clockwise (as seen by the user).
 * Returns null when the phone is lying flat (roll is undefined there).
 *
 * Derivation: with the W3C angles (beta = tilt front/back, gamma = tilt left/right) gravity in the
 * device frame is g = (sin(gamma)cos(beta), -sin(beta), -cos(gamma)cos(beta)); the roll is the angle of
 * its projection on the screen plane, measured from "straight down".
 */
export function rollFromOrientation(beta, gamma, screenAngle = 0) {
  if (beta == null || gamma == null) return null;
  const b = (beta * Math.PI) / 180;
  const g = (gamma * Math.PI) / 180;
  const gx = Math.sin(g) * Math.cos(b);
  const gy = -Math.sin(b);
  if (Math.hypot(gx, gy) < 0.35) return null; // nearly flat on a table
  let roll = (Math.atan2(gx, -gy) * 180) / Math.PI + screenAngle;
  roll = ((((roll + 180) % 360) + 360) % 360) - 180;
  return roll;
}

export function screenAngle() {
  if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.angle === 'number') {
    return screen.orientation.angle;
  }
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

export class Level {
  /** @param {(roll: number | null) => void} onRoll */
  constructor(onRoll) {
    this.onRoll = onRoll;
    this.active = false;
    this.resting = false;
    this.smooth = null;
    this.handler = (e) => {
      const r = rollFromOrientation(e.beta, e.gamma, screenAngle());
      if (r == null) {
        this.smooth = null;
        this.onRoll(null);
        return;
      }
      // Light smoothing; handle wrap-around at +/-180.
      if (this.smooth == null) this.smooth = r;
      else {
        let d = r - this.smooth;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        this.smooth += d * 0.35;
      }
      this.onRoll(this.smooth);
    };
  }

  static supported() {
    return typeof DeviceOrientationEvent !== 'undefined';
  }

  /** Must be called from a user gesture on iOS. Resolves true when readings will arrive. */
  async enable() {
    if (!Level.supported()) return false;
    if (this.active) return true;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') return false;
      }
    } catch {
      return false;
    }
    if (!this.resting) window.addEventListener('deviceorientation', this.handler); // the tap may have opened a sheet as well
    this.active = true;
    return true;
  }

  /** Nobody can see it now (true), or somebody can again. This does not make iOS ask for permission again. */
  rest(on) {
    this.resting = on;
    if (!this.active) return;
    if (on) window.removeEventListener('deviceorientation', this.handler);
    else window.addEventListener('deviceorientation', this.handler); // once more makes no difference
  }

  disable() {
    if (!this.active) return;
    window.removeEventListener('deviceorientation', this.handler);
    this.active = false;
    this.smooth = null;
    this.onRoll(null);
  }
}
