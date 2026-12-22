// Tone of a clip: the same curve the photo engine uses, but one for the whole picture and slow to change, so it never flickers.

const LIFT = 0.32; // shadows
const TARGET = 0.4; // wanted mean brightness
const MOST = 1.35; // highest overall gain
const BLACK = 0.03; // deepest black point

/**
 * @param {Uint8Array} px tile statistics of a frame (filter.js), brightness in every fourth byte
 * @returns {number[]} [black point, gain in stops, lift of the shadows]
 */
export function wanted(px) {
  const y = new Float32Array(px.length / 4);
  for (let i = 0; i < y.length; i++) y[i] = px[i * 4 + 3] / 255;
  y.sort();
  const n = y.length;
  const black = Math.min(BLACK, Math.max(0, y[Math.floor(0.004 * n)] - 0.02));
  const toe = (v) => (v * v * (1 + black)) / (v + black + 1e-5); // as in the shader; keeps the order
  const q = (f) => toe(y[Math.min(n - 1, Math.floor(f * n))]);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += toe(y[i]) / n;
  const middle = 0.5 * (mean + q(0.5));
  const room = 0.92 / Math.max(q(0.99), 0.05); // only as far as the bright end leaves room
  const gain = Math.max(1, Math.min(MOST, 1 + (Math.min(room, TARGET / Math.max(middle, 0.01)) - 1) * 0.8));
  const dark = Math.max(0, 1 - (q(0.1) * gain) / 0.3);
  return [black, Math.log2(gain), LIFT * (0.35 + 0.65 * dark)];
}

/** Smooths what is wanted over about a second, looking ahead as far as the path does. */
export class Tone {
  constructor(look) {
    this.look = look;
    this.list = []; // per frame
    this.now = null;
  }

  add(px) {
    this.list.push(px ? wanted(px) : null);
  }

  /** @returns {number[]} for the shader: [black point, gain, lift] */
  at(i, step = 1 / 30) {
    const sum = [0, 0, 0];
    let n = 0;
    for (let k = i; k <= i + this.look && k < this.list.length; k++) if (this.list[k]) (this.list[k].forEach((v, c) => (sum[c] += v)), n++);
    if (n) {
      const mean = sum.map((v) => v / n);
      const a = this.now ? 1 - Math.exp(-step / 0.8) : 1;
      this.now = this.now ? this.now.map((v, c) => v + a * (mean[c] - v)) : mean;
    }
    const [black, gain, lift] = this.now || [0, 0, 0];
    return [black, 2 ** gain, lift, 1];
  }
}
