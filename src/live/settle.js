// Steadies the outline over time and decides whether there is anybody to keep sharp.

const ENOUGH = 0.03; // share of the picture that has to be surely subject before the background is blurred
const SURE = 0.6 * 255;
const SPECK = 0.006; // share of the picture: smaller holes and islands are mistakes of the model

export class Settle {
  constructor() {
    this.steady = null; // the outline so far, 0..255 per point
    this.out = null;
    this.reset();
  }

  reset() {
    this.fresh = true;
    this.coverage = 0; // share of the picture that is surely subject
    this.active = false;
  }

  /**
   * @param {Uint8Array} mask the newest outline
   * @param {number} w points per row
   * @param {number} [enough] share of the picture that makes a subject; less where the user has pointed at it
   * @returns {Uint8Array} the steadied one; the same memory every time
   */
  add(mask, w, enough = ENOUGH) {
    const n = mask.length;
    if (!this.steady || this.steady.length !== n) {
      this.steady = new Float32Array(n);
      this.out = new Uint8Array(n);
      this.fresh = true;
    }
    const { steady, out, fresh } = this;
    let strong = 0;
    for (let i = 0; i < n; i++) {
      const d = mask[i] - steady[i];
      // Small changes are the model's own flicker and fade in slowly; a big one is movement and counts at once.
      const k = fresh ? 1 : Math.min(1, 0.4 + (d < 0 ? -d : d) * 0.005);
      const v = (steady[i] += d * k);
      if (v > SURE) strong++;
      out[i] = v + 0.5;
    }
    this.fresh = false;
    this.coverage = strong / n;
    // A little slack, so that the effect does not come and go with a subject at the edge of detection.
    this.active = this.coverage >= (this.active ? enough * 0.6 : enough);
    this._clean(w, 0, 200, 255); // holes: a soft patch in the middle of a chest
    this._clean(w, 56, 256, 0, Math.min(SPECK, enough)); // islands: a sharp patch on the wall
    return out;
  }

  /** Patches of points from lo up to hi that lie inside the picture and are too small to be real: set them to `value`. */
  _clean(w, lo, hi, value, speck = SPECK) {
    const { out } = this;
    const n = out.length;
    const runs = []; // every row cut into runs of such points; runs that touch each other are one patch
    const patch = (r) => {
      while (r.up) {
        if (r.up.up) r.up = r.up.up;
        r = r.up;
      }
      return r;
    };
    let above = 0; // first run of the row above
    for (let row = 0; row < n; row += w) {
      const first = runs.length;
      for (let i = row; i < row + w; i++) {
        if (out[i] < lo || out[i] >= hi) continue;
        const from = i;
        while (i < row + w && out[i] >= lo && out[i] < hi) i++;
        const run = { from, end: i, size: i - from, edge: from === row || i === row + w || row === 0 || row + w === n, up: null };
        runs.push(run);
        while (above < first && runs[above].end <= from - w) above++;
        for (let k = above; k < first && runs[k].from < i - w; k++) {
          const p = patch(runs[k]);
          const q = patch(run);
          if (p === q) continue;
          q.up = p;
          p.size += q.size;
          p.edge ||= q.edge;
        }
      }
      above = first;
    }
    for (const r of runs) {
      const p = patch(r);
      if (!p.edge && p.size < n * speck) out.fill(value, r.from, r.end);
    }
  }
}
