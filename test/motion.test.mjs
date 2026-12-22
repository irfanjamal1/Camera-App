import { estimateShift, grayFromRGBA, TurnTracker } from '../src/motion.js';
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
// The panorama's tracker: a pinhole camera turning in front of a scene wrapped around it.
const TW = 240, TH = 320, F = 0.748 * TH; // as the app assumes
let seed = 5;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const waves = Array.from({ length: 30 }, () => [(rand() - 0.5) * 0.5, (rand() - 0.5) * 0.5, rand() * 6.28, 14 + rand() * 20]);
const sceneAt = (u, v) => { let s = 120; for (const [a, b, p, amp] of waves) s += amp * Math.sin(a * u + b * v + p) * 0.35; return s; };
// Separate things in front of a plain background, as in most real places: nothing to hold on to between them.
const RW = 1600, RH = 1000, things = new Float32Array(RW * RH);
for (let j = 0; j < RH; j++) for (let i = 0; i < RW; i++) things[j * RW + i] = 90 + (50 * i) / RW + (20 * j) / RH;
for (let k = 0; k < 420; k++) {
  const [x0, y0, a, b, tint, round] = [rand() * RW, rand() * RH, 5 + rand() * 40, 5 + rand() * 40, 50 + rand() * 150, rand() < 0.5];
  for (let j = Math.floor(y0); j < Math.min(RH, y0 + (round ? a : b)); j++) for (let i = Math.floor(x0); i < Math.min(RW, x0 + a); i++) if (!round || Math.hypot(i - x0 - a / 2, j - y0 - a / 2) < a / 2) things[j * RW + i] = tint;
}
const thingAt = (u, v) => {
  const x = Math.min(RW - 2, Math.max(0, (u + 200) * 2)), y = Math.min(RH - 2, Math.max(0, (v + 250) * 2)), i = Math.floor(x), j = Math.floor(y), p = j * RW + i, ax = x - i, ay = y - j;
  return (things[p] * (1 - ax) + things[p + 1] * ax) * (1 - ay) + (things[p + RW] * (1 - ax) + things[p + RW + 1] * ax) * ay;
};
/** The camera's picture: aimed at (yaw, pitch), rolled, all in radians; light = brightness; plain = nothing to see but noise. */
function view({ yaw = 0, pitch = 0, roll = 0, light = 1, noise = 3, plain = false, far = 0, scene = sceneAt }) {
  const d = new Uint8ClampedArray(TW * TH * 4);
  const [cp, sp, cr, sr] = [Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
  for (let j = 0; j < TH; j++) for (let i = 0; i < TW; i++) {
    const x0 = i - (TW - 1) / 2, y0 = j - (TH - 1) / 2;
    const x = x0 * cr - y0 * sr, y1 = x0 * sr + y0 * cr;
    const y = y1 * cp - F * sp, z = y1 * sp + F * cp;
    const v = (plain ? 120 : scene((Math.atan2(x, z) + yaw + far) * F, (y / Math.hypot(x, z)) * F)) * light + (rand() + rand() - 1) * noise;
    const o = (j * TW + i) * 4;
    d[o] = v * 1.05; d[o + 1] = v; d[o + 2] = v * 0.9; d[o + 3] = 255;
  }
  return d;
}
const near = (what, got, want, tol) => { const ok = Math.abs(got - want) <= tol; if (!ok) fails++; console.log((ok ? '  ok   ' : '  FAIL ') + what + ': ' + got.toFixed(3) + ' (true ' + want.toFixed(3) + ')'); };
const yes = (what, ok) => { if (!ok) fails++; console.log((ok ? '  ok   ' : '  FAIL ') + what); };
{
  const t = new TurnTracker(TW, TH, F);
  const path = (k) => ({ yaw: 0.012 * k, pitch: 0.02 * Math.sin(k / 6), roll: 0.015 * Math.sin(k / 9), light: k < 10 ? 1 : Math.max(0.7, 1 - 0.05 * (k - 9)) });
  let x = 0, y = 0, tone = 1, worst = 0, last = 0, ms = 0;
  for (let k = 0; k <= 40; k++) {
    const pic = view(path(k));
    const t0 = performance.now();
    const m = t.next(pic, k * 33);
    ms += performance.now() - t0;
    if (!m.ok) { fails++; console.log('  FAIL lost at step ' + k); break; }
    x -= m.x; y -= m.y; tone *= m.tone[1];
    if (k) worst = Math.max(worst, Math.abs(-m.x - 0.012 * F));
    last = k;
  }
  console.log('tracker ' + (ms / 41).toFixed(1) + ' ms a picture');
  // 1 small pixel = 6 pixels of the camera's picture
  near('turn: every step sideways to within 0.06 small pixels', worst, 0, 0.06);
  near('turn: the whole way sideways, without drift', x, 0.012 * last * F, 0.6);
  near('turn: up and down', y, -Math.tan(path(last).pitch) * F, 0.9);
  near('turn: brightness', tone, path(last).light, 0.02);
  yes('an unrelated picture is refused', !t.next(view({ far: 30 }), 41 * 33).ok);
  const back = t.next(view({ ...path(last), yaw: path(last).yaw - 0.05 }), 45 * 33);
  yes('found again after it was lost', back.ok);
  near('and in the right place', -back.x, -0.05 * F, 0.15);
}
{
  // Few pictures a second, and the turn starts and stops from one to the next: the picture counts, not the forecast.
  let worst = 0, lost = 0, pictures = 0;
  for (let run = 0; run < 14; run++) {
    const step = 0.03 + 0.004 * run; // radians from picture to picture: 8 to 21 small pixels
    const t = new TurnTracker(TW, TH, F);
    let x = 0, yaw = 0.05 * run, from = yaw;
    for (let k = 0; k < 8; k++) {
      if (k > (run & 1) && k < 6) yaw += step;
      const m = t.next(view({ yaw, noise: 1, scene: thingAt }), k * 120 + (k % 3) * 25);
      pictures++;
      if (!m.ok) lost++;
      x -= m.x;
      worst = Math.max(worst, Math.abs(x - (yaw - from) * F));
    }
  }
  near('8 pictures a second, sudden start and stop, ' + pictures + ' pictures: never further off than', worst, 0, 0.3);
  yes('and never lost', !lost);
}
{
  // The same picture twice (the frame loop on a timer): stands still, then goes on.
  const t = new TurnTracker(TW, TH, F);
  let x = 0;
  for (let k = 0; k <= 12; k++) {
    const same = view({ yaw: 0.02 * k, noise: 0, scene: thingAt });
    for (const again of [0, 1]) x -= t.next(same, (2 * k + again) * 33).x;
  }
  near('every picture twice', x, 0.24 * F, 0.4);
}
{
  // From a scene into a plain wall: carries on at the same speed, as far as anyone can tell.
  const t = new TurnTracker(TW, TH, F);
  for (let k = 0; k <= 12; k++) t.next(view({ yaw: 0.012 * k }), k * 33);
  t._reference({ rgba: view({ plain: true }), soft: new Float32Array(TW * TH).fill(120), small: new Float32Array((TW / 4) * (TH / 4)).fill(120) });
  let x = 0, guess = 0;
  for (let k = 13; k < 23; k++) { const m = t.next(view({ plain: true }), k * 33); x -= m.x; guess += m.guess ? 1 : 0; }
  near('plain wall: goes on at the last speed', x, 0.12 * F, 6);
  yes('and says that it is guessing', guess >= 8);
}
{
  // The camera's exposure goes down and up during a sweep, and the shutter is tapped at any moment of it. Where two strips
  // meet they have to be equally bright, the last piece included. Nothing is drawn here: Pano is only asked what it would draw.
  const paper = new Proxy({}, { get: (_, k) => (k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}), set: () => true });
  globalThis.document = { createElement: () => ({ getContext: () => paper }) };
  const { Pano } = await import('../src/pano.js');
  const pictures = [];
  for (let k = 0, light = 1; k <= 16; k++) {
    if (k > 5 && k < 15) light *= k < 10 ? 0.93 : 1.08;
    pictures.push({ light, small: view({ yaw: 0.045 * k, light, noise: 1, scene: thingAt }) });
  }
  let step = 0, seams = 0;
  for (let stop = 7; stop <= 16; stop++) {
    let cam = pictures[0];
    const pano = new Pano({ videoWidth: TW * 4, videoHeight: TH * 4, requestVideoFrameCallback() {} });
    pano._grab = (canvas) => (canvas.light = cam.light);
    pano._small = () => cam.small;
    let before = null;
    pano._draw = (frame, a, b, cx, cy, map, cells, soft, shade) => {
      const light = frame.light;
      const at = (x) => light * (shade ? shade.start[1] + (shade.end[1] - shade.start[1]) * Math.min(1, Math.max(0, (x - shade.from) / (shade.to - shade.from))) : 1);
      const x = soft > 0 ? a + 16 : b - 16; // the middle of the blend
      if (soft) step = Math.max(step, Math.abs(at(x) / before(x) - 1));
      if (soft) seams++;
      before = at;
    };
    pano.start();
    const t0 = performance.now();
    for (let k = 1; k <= stop; k++) {
      cam = pictures[k];
      pano._frame(t0 + k * 100);
    }
    pano._end();
    pano.abort();
  }
  near('exposure changing by 8% a picture, ' + seams + ' seams: largest step in brightness', step, 0, 0.02);
  yes('and there were seams to look at', seams > 80);

  // Pictures at uneven times, some of them late, as on a busy phone: the advice to go slower still comes, and only when it is right.
  const advice = (degrees) => {
    const said = [];
    const pano = new Pano({ videoWidth: TW * 4, videoHeight: TH * 4, requestVideoFrameCallback() {} }, { onWarn: (m) => said.push(m) });
    let yaw = 0;
    pano._grab = pano._draw = () => {};
    pano._small = () => view({ yaw, noise: 1, scene: thingAt });
    pano.start();
    const t0 = performance.now();
    for (let t = 0, k = 0; t < 1300; k++) {
      t += [70, 130, 50, 110, 90][k % 5];
      yaw = ((degrees * Math.PI) / 180 / 1000) * Math.max(0, t - [0, 45, 10, 60, 20, 5, 50][k % 7]);
      pano._frame(t0 + t);
    }
    pano.abort();
    return said;
  };
  const [fast, fine] = [advice(63), advice(38)];
  yes('63 degrees a second: asks to go slower, once', fast.length === 1 && /slower/.test(fast[0]));
  yes('38 degrees a second: says nothing', fine.length === 0);
}
// grayFromRGBA sanity
const rgba = new Uint8ClampedArray(8 * 8 * 4).fill(100);
const g = grayFromRGBA(rgba, 8, 8, 2);
console.log('gray', g.w, g.h, g.data[0].toFixed(1));
console.log(fails ? 'FAIL' : 'PASS', 'worst', worst.toFixed(3));
process.exit(fails ? 1 : 0); // run.mjs looks at nothing else
