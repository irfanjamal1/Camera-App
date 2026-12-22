// Portrait: a tap on the viewfinder chooses what stays sharp, and a ring marks the place. It has nothing to do with
// focus, which a web page cannot set.

import { el } from '../util.js';

export class SubjectTap {
  /**
   * @param {HTMLElement} finder shows exactly what the photo will contain
   * @param {() => ({key: string, w: number, h: number, mirrored: boolean} | null | undefined)} view what the viewfinder
   *        shows: the share of the camera's whole picture (at zoom 1), and whether it is mirrored. With another key the
   *        point is forgotten. Null: there is nothing to choose now; undefined: no picture yet.
   * @param {(spot: object | null) => void} [onChange] another thing is marked now, or none in the visible picture
   */
  constructor(finder, view, onChange = () => {}) {
    this.finder = finder;
    this.view = view;
    this.onChange = onChange;
    this.shown = null; // the spot the ring stands for
    this.spot = null; // distance from the middle of the camera's whole picture, so that zoom and aspect may change
    this.ring = el('button', { class: 'subjring', type: 'button', 'aria-label': 'This stays sharp. Tap to undo', hidden: true });
    finder.insertBefore(this.ring, finder.querySelector('#hud'));
  }

  /** @returns {'set' | 'cleared' | ''} what the tap did */
  click(e) {
    const v = this.view();
    if (!v) return '';
    if (this.ring.contains(e.target)) {
      this.spot = null;
      this.sync();
      return 'cleared';
    }
    if (e.target.closest('button, input, .tray')) return '';
    const r = this.finder.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return '';
    this.spot = { key: v.key, x: ((v.mirrored ? 1 - x : x) - 0.5) * v.w, y: (y - 0.5) * v.h };
    this.sync();
    return 'set';
  }

  /** The place in the photo, 0..1, or null: nothing chosen, or no longer in the picture. */
  at(mirrored = false) {
    const v = this.spot && this.view();
    if (!v || v.key !== this.spot.key) return null;
    const x = 0.5 + this.spot.x / v.w;
    const y = 0.5 + this.spot.y / v.h;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [mirrored ? 1 - x : x, y] : null;
  }

  /** The viewfinder shows something else now: another mode, camera, zoom or shape. */
  sync() {
    const v = this.view();
    if (v === undefined) return;
    if (!v || (this.spot && v.key !== this.spot.key)) this.spot = null;
    const p = v && this.at(v.mirrored);
    this.ring.hidden = !p;
    if (p) {
      this.ring.style.left = (p[0] * 100).toFixed(2) + '%';
      this.ring.style.top = (p[1] * 100).toFixed(2) + '%';
    }
    const now = p ? this.spot : null;
    if (now === this.shown) return;
    this.shown = now;
    this.onChange(now);
  }
}
