// When to offer Night. Only thresholds and timing, no page access, so that it can be tested with a made-up clock.
//
// The camera's exposure control aims at a mean brightness of about 118 (of 255). In the dark it runs out of exposure
// time and gain, and the picture stays below that. With the usual gamma of 2.2, a mean of 45 is three stops short of
// the aim and 60 is two. In between nothing changes, so that the offer cannot flicker.
const DARK = 45;
const BRIGHT = 60;
const WAIT_MS = 2000; // it has to stay dark this long
const SHOW_MS = 12000; // no answer for this long means no
const PAUSE_MS = 10 * 60000; // after that, and after a yes, it stays away
const AGAIN_MS = 30000; // when the light has ended it

export class NightOffer {
  /** @param {(on: boolean) => void} show */
  constructor(show) {
    this.show = show;
    this.on = false;
    this.since = null; // dark since
    this.until = 0; // on screen until
    this.quiet = 0; // nothing before
  }

  /** One measurement: mean brightness, 0 to 255, at the time `now` (ms). */
  see(luma, now) {
    if (this.on) {
      if (luma > BRIGHT) this._end(now + AGAIN_MS);
      else if (now >= this.until) this._end(now + PAUSE_MS);
      return;
    }
    if (luma > BRIGHT) this.since = null;
    if (luma >= DARK) return;
    if (this.since === null) this.since = now;
    if (now - this.since < WAIT_MS || now < this.quiet) return;
    this.on = true;
    this.until = now + SHOW_MS;
    this.show(true);
  }

  /** Taken, or out of place now (another mode, flash on, a sheet in front). */
  stop(now) {
    this.since = null;
    if (this.on) this._end(now + PAUSE_MS);
  }

  _end(quiet) {
    this.on = false;
    this.since = null;
    this.quiet = quiet;
    this.show(false);
  }
}
