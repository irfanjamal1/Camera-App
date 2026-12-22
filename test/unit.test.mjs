// Pure-logic unit tests (no browser).
import { rollFromOrientation } from '../src/level.js';
import { matchOrientation } from '../src/sysstill.js';
import { safeLink } from '../src/qr.js';
import { load, DEFAULTS } from '../src/settings.js';
import { filterMatrix, isIdentity, cropRect, aspectValue, cssFilter } from '../src/frame.js';
import { fmtTime, fmtBytes, even } from '../src/util.js';
let fails = 0, passes = 0;
const ok = (name, cond, detail = '') => { if (cond) passes++; else { fails++; console.log('FAIL', name, detail); } };
const near = (a, b, e = 0.5) => Math.abs(a - b) <= e;

// --- level: W3C beta/gamma for known poses (R = Rz(alpha) Rx(beta) Ry(gamma)) ---
// Build beta/gamma from a gravity vector in device coordinates, then check the roll.
function anglesFromGravity(gx, gy, gz) {
  // g = (sin(g)cos(b), -sin(b), -cos(g)cos(b))  =>  beta = asin(-gy), gamma = atan2(gx, -gz)
  const beta = Math.asin(Math.max(-1, Math.min(1, -gy)));
  let gamma = Math.atan2(gx, -gz);
  let b = beta * 180 / Math.PI, g = gamma * 180 / Math.PI;
  // normalise gamma into [-90, 90) the way browsers report it
  if (g >= 90) { g -= 180; b = 180 - b; } else if (g < -90) { g += 180; b = 180 - b; }
  if (b > 180) b -= 360;
  return { beta: b, gamma: g };
}
for (const deg of [0, 5, -5, 20, -20, 45, -45, 80, -80, 90, -90, 135, -135, 179]) {
  const t = deg * Math.PI / 180;
  // phone upright, turned clockwise by `deg` as the user sees it, tilted back slightly (10 deg)
  const tilt = 10 * Math.PI / 180;
  const g = [Math.sin(t) * Math.cos(tilt), -Math.cos(t) * Math.cos(tilt), -Math.sin(tilt)];
  const a = anglesFromGravity(...g);
  const roll = rollFromOrientation(a.beta, a.gamma, 0);
  ok('roll ' + deg, roll != null && (near(roll, deg, 0.6) || near(Math.abs(roll), 180, 0.6) && Math.abs(deg) > 178), `got ${roll} (beta ${a.beta.toFixed(1)}, gamma ${a.gamma.toFixed(1)})`);
}
ok('upright: beta 90 gamma 0 -> 0', near(rollFromOrientation(90, 0, 0), 0));
ok('flat on a table -> null', rollFromOrientation(0, 0, 0) === null && rollFromOrientation(3, 2, 0) === null);
ok('missing sensor data -> null', rollFromOrientation(null, null, 0) === null);
// UI rotated to landscape (top of phone to the left: device roll -90, screen angle 90) reads level
ok('landscape UI compensates', near(rollFromOrientation(0, -90, 90), 0));
ok('other landscape (roll +90, screen angle 270)', near(rollFromOrientation(0, 90, 270), 0) || near(Math.abs(rollFromOrientation(0, 90, 270)), 360));

// --- system photo orientation matching ---
const N = 32;
function scene(seed) { const a = new Float32Array(N * N); let s = seed; const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) a[y * N + x] = 40 + 120 * (x / N) * (y / N) + 60 * ((x < 10 && y < 8) ? 1 : 0) + 25 * r(); return a; }
function turn(src, rot, flip) { // same convention as the app: optional horizontal flip, then clockwise rotation
  const out = new Float32Array(N * N);
  for (let Y = 0; Y < N; Y++) for (let X = 0; X < N; X++) {
    let x, y;
    if (rot === 0) { x = X; y = Y; } else if (rot === 90) { x = Y; y = N - 1 - X; } else if (rot === 180) { x = N - 1 - X; y = N - 1 - Y; } else { x = N - 1 - Y; y = X; }
    if (flip) x = N - 1 - x;
    out[Y * N + X] = src[y * N + x];
  }
  return out;
}
const inv = (rot, flip) => (flip ? { rot, flip } : { rot: (360 - rot) % 360, flip: false }); // a flip+rotation is its own inverse
const frame = scene(5);
for (const flip of [false, true]) for (const rot of [0, 90, 180, 270]) {
  const photo = turn(frame, rot, flip); // what the "system" returned
  for (let i = 0; i < photo.length; i++) photo[i] = photo[i] * 1.4 + 30; // different exposure (flash)
  const sameShape = !(rot === 90 || rot === 270);
  const m = matchOrientation(frame, photo, sameShape);
  const want = inv(rot, flip);
  ok(`match rot ${rot} flip ${flip}`, m.confident && m.t.rot === want.rot && m.t.flip === want.flip, JSON.stringify(m));
}
// featureless scene must not be trusted
const blank = new Float32Array(N * N).fill(100);
ok('blank scene is not confident', matchOrientation(blank, blank, true).confident === false);
// left-right symmetric scene: flip is ambiguous -> not confident
const sym = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) sym[y * N + x] = 50 + 4 * y + 30 * Math.cos((x - 15.5) / 5);
ok('mirror-symmetric scene is not confident', matchOrientation(sym, sym, true).confident === false);

// --- QR links ---
ok('https link allowed', safeLink('https://example.com/a?b=1').href === 'https://example.com/a?b=1');
ok('http link allowed', !!safeLink(' http://example.org '));
for (const bad of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'tel:+123', 'sms:123', 'intent://x', 'example.com', '', 'https://user:pw@evil.example/', 'ftp://x.y', 'blob:https://a/b', 'x'.repeat(3000), null, 42]) ok('rejected: ' + String(bad).slice(0, 30), safeLink(bad) === null);

// --- settings validation ---
globalThis.localStorage = { getItem: () => JSON.stringify({ mode: 'pano', timer: 5, zoom: 2.5, aspect: '16:9', torch: true, flash: 'bogus', depth: 99, filter: 7, evil: 1, videoFps: 61, __proto__: { x: 1 } }) };
const st = load();
ok('valid saved values kept', st.mode === 'pano' && st.timer === 5 && st.zoom === 2.5 && st.aspect === '16:9');
ok('invalid saved values replaced by defaults', st.flash === DEFAULTS.flash && st.depth === DEFAULTS.depth && st.filter === DEFAULTS.filter && st.videoFps === DEFAULTS.videoFps && !('evil' in st));
ok('light never starts on', st.torch === false);
globalThis.localStorage = { getItem: () => '{not json' };
ok('corrupt JSON -> defaults', load().mode === 'photo');
globalThis.localStorage = { getItem: () => { throw new Error('blocked'); } };
ok('storage blocked -> defaults', load().mode === 'photo');

// --- frame helpers ---
ok('identity filter', isIdentity(filterMatrix('none', 0)) && cssFilter('none', 0) === 'none');
const mono = filterMatrix('mono', 0);
ok('mono rows equal (grey output)', near(mono[0], mono[4], 1e-6) && near(mono[1], mono[5], 1e-6) && near(mono[2], mono[6], 1e-6));
const c = cropRect(3024, 4032, aspectValue('1:1', true), 1);
ok('1:1 crop of a 3:4 frame', near(c.sw, 3024) && near(c.sh, 3024) && near(c.sy, 504));
const c2 = cropRect(3024, 4032, aspectValue('16:9', true), 2);
ok('16:9 + 2x crop', near(c2.sw, 4032 * 9 / 16 / 2, 1) && near(c2.sh, 2016, 1) && near(c2.sx + c2.sw / 2, 1512, 1));
ok('time formatting', fmtTime(0) === '0:00' && fmtTime(75) === '1:15' && fmtTime(3725) === '1:02:05');
ok('byte formatting', fmtBytes(500) === '1 KB' && fmtBytes(5 * 1048576) === '5.0 MB' && fmtBytes(50 * 1048576) === '50 MB');
ok('even()', even(721) === 722 && even(720) === 720 && even(1) === 2);

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
