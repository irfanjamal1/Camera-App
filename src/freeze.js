// The last picture, kept on screen while the camera switches, so the viewfinder does not go black.
//
// It is a small canvas over the live view: quick to fill, and slightly soft, which says "not live".
// It removes itself after a while whatever happens to the camera: a picture that stands still must
// never pass for a live one.

import { log, nextFrame } from './util.js';

const SIDE = 480; // longer side of the copy
const LIMIT_MS = 9000; // a little longer than the camera may take to answer (camera.js)

export class Freeze {
  /**
   * @param {HTMLCanvasElement} canvas lies over the live view, same place and size
   * @param {HTMLVideoElement} video the live view
   * @param {() => (import('./live/view.js').LiveView | null)} effect what is drawn over the live view now, if anything
   */
  constructor(canvas, video, effect) {
    this.canvas = canvas;
    this.video = video;
    this.effect = effect;
    this.turn = 0;
    this.timer = 0;
  }

  get on() {
    return !this.canvas.hidden;
  }

  /**
   * Keep what the viewfinder shows now. Already keeping a picture: that one stays, with a new time limit.
   * @param {number} limit ms until it goes by itself; 0 = the caller sees to it (only while nobody can look,
   *        or while a message says that the camera is resting)
   */
  hold(limit = LIMIT_MS) {
    this.turn++;
    clearTimeout(this.timer);
    if (!this.on && !this._copy()) return;
    this.canvas.hidden = false;
    if (limit) this.timer = setTimeout(() => this.release(), limit);
  }

  _copy() {
    const view = this.effect();
    const from = view ? view.canvas : this.video;
    const w = view ? from.width : from.videoWidth;
    const h = view ? from.height : from.videoHeight;
    if (!w || !h || (!view && from.readyState < 2)) return false; // nothing on screen yet
    try {
      if (view) view.engine.redraw(); // a WebGL canvas forgets its picture once it has been shown
      const k = Math.min(1, SIDE / Math.max(w, h));
      this.canvas.width = Math.round(w * k);
      this.canvas.height = Math.round(h * k);
      this.canvas.getContext('2d', { alpha: false }).drawImage(from, 0, 0, this.canvas.width, this.canvas.height);
      this.canvas.style.transform = from.style.transform; // mirrored, zoomed and coloured like the original
      this.canvas.style.filter = from.style.filter;
      return true;
    } catch (e) {
      log('last picture', e);
      return false;
    }
  }

  /** The camera delivers again: go as soon as the live view has drawn its next picture. */
  async end() {
    const turn = ++this.turn;
    if (!this.on) return;
    await nextFrame(this.video, 250);
    if (turn === this.turn) this.release();
  }

  release() {
    this.turn++;
    clearTimeout(this.timer);
    this.canvas.hidden = true;
  }
}
