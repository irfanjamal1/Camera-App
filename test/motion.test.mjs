import { estimateShift, grayFromRGBA } from '../src/motion.js';
// Smooth random texture (sum of sines + noise) so sub-pixel shifts are meaningful.
function tex(W, H, seed) {
  const a = new Float32Array(W * H);
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const comps = Array.from({ length: 24 }, () => [rnd() * 0.25, rnd() * 0.25, rnd() * 6.28, 20 + rnd() * 40]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 128;
    for (const [fx, fy, ph, amp] of comps) v += amp * Math.sin(fx * x + fy * y + ph) / 4;
    a[y * W + x] = v;
  }
  return a;
}
function sample(big, BW, x0, y0, w, h, noise = 0, seed = 7) {
  const out = new Float32Array(w * h);
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // bilinear sample for fractional offsets
    const fx = x + x0, fy = y + y0;
    const ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy;
    const p = (X, Y) => big[Y * BW + X];
    out[y * w + x] = (1 - ay) * ((1 - ax) * p(ix, iy) + ax * p(ix + 1, iy)) + ay * ((1 - ax) * p(ix, iy + 1) + ax * p(ix + 1, iy + 1)) + noise * rnd();
  }
  return out;
}
const BW = 600, BH = 500, w = 240, h = 320;
const big = tex(BW, BH, 12345);
let worst = 0, fails = 0;
const cases = [[0,0],[5,0],[-7,2],[12.4,-3.3],[-18.6,4.5],[25,-6],[-30,7],[3.5,0.5],[40,0],[-40,-10]];
for (const [sx, sy] of cases) {
  const ref = sample(big, BW, 100, 80, w, h, 6, 1);
  // content at (x,y) in ref appears at (x+dx, y+dy) in cur  <=> cur(x,y) = scene(x - dx + 100, ...)
  const cur = sample(big, BW, 100 - sx, 80 - sy, w, h, 6, 2);
  const t0 = performance.now();
  const r = estimateShift(ref, cur, w, h, { rx: 44, ry: 12 });
  const dt = performance.now() - t0;
  const err = Math.hypot(r.dx - sx, r.dy - sy);
  worst = Math.max(worst, err);
  if (err > 0.15) fails++;
  console.log(`true (${sx},${sy}) est (${r.dx.toFixed(2)},${r.dy.toFixed(2)}) err ${err.toFixed(2)} score ${r.score.toFixed(2)} flat ${r.flat.toFixed(2)} ${dt.toFixed(1)}ms`);
}
// grayFromRGBA sanity
const rgba = new Uint8ClampedArray(8 * 8 * 4).fill(100);
const g = grayFromRGBA(rgba, 8, 8, 2);
console.log('gray', g.w, g.h, g.data[0].toFixed(1));
console.log(fails ? 'FAIL' : 'PASS', 'worst', worst.toFixed(3));
