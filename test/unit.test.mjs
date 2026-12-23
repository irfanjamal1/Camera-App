// Pure-logic unit tests (no browser).
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Level, rollFromOrientation } from '../src/level.js';
import { matchOrientation } from '../src/sysstill.js';
import { safeLink } from '../src/qr.js';
import { load, DEFAULTS } from '../src/settings.js';
import { filterMatrix, isIdentity, cropRect, aspectValue, cssFilter, applyMatrix } from '../src/frame.js';
import { fmtTime, fmtBytes, even } from '../src/util.js';
import { planFrames } from '../src/tidy.js';
import { Burst, noiseLevels } from '../src/photo/burst.js';
import { finish } from '../src/photo/finish.js';
import { jpeg } from '../src/photo/file.js';
import { bestRear, constraints, keepRear } from '../src/request.js';
import { Camera } from '../src/camera.js';
import { Engine } from '../src/engine.js';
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
{
  // Switched on by a tap that also opens the gallery, or in the settings: nobody can see the level then.
  globalThis.window = new EventTarget();
  globalThis.DeviceOrientationEvent = class {};
  let seen = 0;
  const level = new Level(() => seen++);
  const tilt = () => window.dispatchEvent(Object.assign(new Event('deviceorientation'), { beta: 90, gamma: 0 }));
  level.rest(true);
  await level.enable();
  tilt();
  const behind = seen;
  level.rest(false);
  tilt();
  ok('the level stays off behind a sheet, also when it is switched on there', behind === 0 && seen === 1, behind + ' ' + seen);
  delete globalThis.window;
  delete globalThis.DeviceOrientationEvent;
}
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

// --- what the camera is asked for ---
{
  const { streamSpec } = await import('../src/request.js');
  const ask = (o) => { const s = streamSpec({ facing: 'environment', videoRes: '2160', videoFps: 60, ...o }); return s.width + 'x' + s.height + '@' + s.fps; };
  ok('4K with the rear camera only: the film of the front camera has 1080p', ask({ mode: 'video' }) === '3840x2160@60' && ask({ mode: 'video', facing: 'user' }) === '1920x1080@60' && ask({ mode: 'video', facing: 'user', videoRes: '720' }) === '1280x720@60');
  ok('Portrait takes 5 MP, Photo and Night all there is', ask({ mode: 'portrait' }) === '2560x1920@30' && ask({ mode: 'portrait', facing: 'user' }) === '2560x1920@30' && ask({ mode: 'photo' }) === '4032x3024@30' && ask({ mode: 'night' }) === '4032x3024@30');
}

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

// --- Enhance: the tone curve, run as it stands in the shader, and what counts as noise ---
{
  const { Filter, noiseLevels } = await import('../src/video/filter.js');
  const { wanted } = await import('../src/video/tone.js');
  const shaders = {};
  new Filter({ compile: (name, text) => (shaders[name] = text) }, 1920, 1080);
  const lines = shaders['video.show'].match(/float z = raw;[^]*?(?=\n *vec2 h)/)[0].replace(/\bfloat\b/g, 'let');
  const curve = new Function('raw', 'u_tone', `const { min, max, exp } = Math; ${lines}\nreturn z;`);
  const show = (v, [black, stops, lift]) => 255 * curve(v / 255, { x: black, y: 2 ** stops, z: lift, w: 1 });
  let seed = 5;
  const r = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const tones = (f) => wanted(Uint8Array.from({ length: 1200 }, (_, i) => (i % 4 === 3 ? 255 * Math.min(1, f((i >> 2) / 300)) : 0)));
  const day = tones((x) => (x < 0.4 ? 1 : 0.15 + 1.16 * (x - 0.4))); // under a white sky
  ok('Enhance leaves the light tones of a bright day alone', [255, 240, 220, 200].every((v) => near(show(v, day), v, 2)), [255, 240, 220, 200].map((v) => show(v, day).toFixed(1)).join(' '));
  const all = Array.from({ length: 1500 }, () => { const [a, b, c, d] = [r(), r(), 0.2 + 3 * r(), 0.6 * r()]; return tones(() => (r() < d ? 1 : a * r() ** c + b * r())); }); // every setting of tone.js, black point only, up to the most of everything
  const range = [0, 1, 2].map((i) => [Math.min(...all.map((t) => t[i])), Math.max(...all.map((t) => t[i]))]);
  let darkest = 255, back = 0;
  for (const t of all) for (let v = 1, was = 0; v <= 255; v++) { const z = show(v, t); if (z <= was) back++; was = z; if (v === 255) darkest = Math.min(darkest, z); }
  ok('white stays white and brighter stays brighter, whatever the tone', darkest > 254.9 && !back && range[0][1] > 0.02 && range[1][1] > 0.3, darkest.toFixed(1) + ' ' + back + JSON.stringify(range));

  // What the filter reads back: per tile the mean difference to the frame before (fine, coarse, colour) and the brightness. TRUST lets
  // a difference in up to 2.5 times the noise and leaves it out from 4.5 times on.
  const levels = (steps) => noiseLevels(Uint8Array.from(steps.flatMap((d, i) => Array.from({ length: 40 }, () => [...d.map((x) => 255 * Math.sqrt(8 * x)), 32 * i + 16]).flat())));
  const times = (steps) => levels(steps).map((n, i) => steps[i].map((d, c) => d / n[c]));
  const trees = times(Array(8).fill([0.1, 0.05, 0.1])); // out of a train window
  ok('what passes by too fast for the search is not taken for noise', trees.every(([fine, coarse, colour]) => fine > 4 && coarse > 4 && 2.5 * colour > 4.5), JSON.stringify(trees[0])); // colour: the largest difference DIFF can hold is 0.25
  const room = [[0.028, 0.0118, 0.058], [0.028, 0.0118, 0.058], [0.021, 0.0086, 0.044], [0.0165, 0.0071, 0.034], [0.01, 0.0051, 0.027], [0.0047, 0.0027, 0.024], [0.0094, 0.0039, 0.02], [0.003, 0.002, 0.016]]; // measured in a noisy clip, dark to bright
  ok('the noise of a dark room is, in the shadows as well', times(room).every((n) => n.every((x) => x < 1.5)), JSON.stringify(times(room)));
}

// --- a colour filter on 12 MP pauses for the page, but not in the background, where every timer takes a second ---
{
  const photo = { width: 4032, height: 3024, getContext: () => ({ getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }) };
  const timer = globalThis.setTimeout;
  let pauses = 0;
  globalThis.setTimeout = (...a) => (pauses++, timer(...a));
  const run = async (hidden) => {
    pauses = 0;
    globalThis.document = { hidden };
    await applyMatrix(photo, filterMatrix('vivid', 0));
    return pauses;
  };
  const [seen, left] = [await run(false), await run(true)];
  globalThis.setTimeout = timer;
  ok('filter pauses on the screen only', seen === 6 && left === 0, seen + ' ' + left);
}

// --- the gallery store, against a stand-in for IndexedDB (t8 has the same store in a browser) ---
{
  const { fault, disk, closed } = await import('./fake-idb.mjs');
  const debug = console.debug;
  console.debug = () => {};
  const notes = new Map();
  globalThis.localStorage = { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => notes.set(k, String(v)), removeItem: (k) => notes.delete(k) };
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const file = (n, type = 'image/jpeg') => new Blob([new Uint8Array(n)], { type });
  let starts = 0;
  let said = [];
  /** The app is opened (again): a store that knows only what is on the disk, with short time limits. */
  const start = async () => {
    const s = await import('../src/store.js?' + ++starts);
    Object.assign(s.LIMITS, { open: 300, read: 300, list: 900, write: 900 });
    said = [];
    s.init({ onNotice: (m) => said.push(m) });
    return s;
  };
  const again = () => (closed(), Object.assign(fault, { put: () => null, ms: () => 0 }), start());
  const rest = async (s) => { await s.settled(); await nap(40); };
  /** Waits for something that takes a moment, longer when the computer is busy. */
  const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await nap(20); };
  const shoot = (s, n, ago = 60000) => Array.from({ length: n }, (_, i) => s.add({ type: 'image', blob: file(1000), created: Date.now() - ago + i }).uid);
  const film = (s, size = 9000) => s.add({ type: 'video', blob: file(9000, 'video/mp4'), size, created: Date.now() });
  const kinds = async (s) => (await s.all()).map((r) => r.type[0]).join('');

  // One capture has no room.
  let s = await start();
  shoot(s, 5);
  await rest(s);
  fault.put = (row) => (row.type === 'video' ? new DOMException('no room', 'QuotaExceededError') : null);
  film(s);
  await rest(s);
  let st = s.status();
  ok('no room for one capture: the others stay in the gallery', (await kinds(s)) === 'viiiii' && (await s.count()) === 6 && st.mode === 'disk' && st.memOnly === 1, (await kinds(s)) + JSON.stringify(st));
  shoot(s, 1, 0);
  await rest(s);
  ok('and what fits is still stored', disk.size === 6, String(disk.size));
  for (let i = 0; i < 2; i++) { s.retry(); await nap(60); await rest(s); }
  ok('the user is told once', said.length === 1 && /full.*This video.*until the app closes/.test(said[0]), said.join(' | '));
  fault.put = () => null;
  s.retry();
  await nap(60);
  await rest(s);
  ok('it is stored when there is room again', disk.size === 7 && s.status().memOnly === 0, disk.size + JSON.stringify(s.status()));

  // A private tab takes no files, and their bytes only up to 40 MB.
  disk.clear();
  s = await again();
  fault.put = (row) => ([row.blob, row.thumb, row.original].some((x) => x instanceof Blob) ? new DOMException('BlobURLs are not yet supported.', 'DataCloneError') : null);
  shoot(s, 3);
  await rest(s);
  film(s, 50e6);
  await rest(s);
  film(s, 50e6);
  await rest(s);
  st = s.status();
  ok('films too large for a private tab: the photos stay in the gallery, and the user is told', (await kinds(s)) === 'vviii' && disk.size === 3 && st.mode === 'disk' && st.memOnly === 2 && said.length === 2, (await kinds(s)) + disk.size + JSON.stringify(st) + said);

  // "Delete all" while the disk does not answer.
  disk.clear();
  s = await again();
  shoot(s, 4);
  await rest(s);
  fault.dead = true;
  await s.all();
  ok('a disk that does not answer: memory mode', s.status().mode === 'memory', JSON.stringify(s.status()));
  await s.clear();
  const [late] = shoot(s, 1, -50);
  s = await again();
  const first = [await s.count(), await s.latest(), (await s.all()).length];
  ok('"Delete all" holds at the next start as well', disk.size === 0 && !first[0] && !first[1] && !first[2] && notes.size === 0, first + ' ' + disk.size + ' ' + [...notes]);
  s.add({ type: 'image', blob: file(10), created: Date.now() }, late);
  await rest(s);
  s = await again();
  ok('and takes nothing that came later', (await s.count()) === 1);

  // One that was being developed when "Delete all" was tapped is no part of it, also when the disk needs a second go.
  fault.dead = true;
  await s.all();
  await s.clear();
  shoot(s, 1, 5000);
  closed(); // the disk answers again, slowly at first
  let deletes = 0;
  fault.ms = (op) => (op === 'delete' && !deletes++ ? 1200 : 0);
  s.retry();
  await until(() => deletes > 1 && disk.size && !s.status().inMemory);
  await rest(s);
  ok('nor one that was still being developed', disk.size === 1 && (await s.count()) === 1 && s.status().memOnly === 0 && notes.size === 0, disk.size + JSON.stringify(s.status()) + [...notes]);

  // Deleted while the store runs from memory.
  disk.clear();
  s = await again();
  const [first2, second2] = shoot(s, 2);
  await rest(s);
  fault.dead = true;
  await s.all();
  await s.del(first2);
  s = await again();
  await until(() => !notes.size);
  ok('deleted while the disk does not answer: gone at the next start, and nothing else', disk.size === 1 && disk.has(second2) && (await s.count()) === 1 && notes.size === 0, [...disk.keys()] + ' ' + [...notes] + JSON.stringify(s.status()));
  fault.ms = (op) => (op === 'put' ? 1200 : 0);
  const slow = film(s);
  await until(() => s.status().mode === 'memory');
  const waiting = s.status();
  await s.del(slow.uid);
  await until(() => !notes.size);
  await rest(s);
  ok('and one whose write lands after it was deleted', waiting.mode === 'memory' && s.status().mode === 'disk' && disk.size === 1 && (await kinds(s)) === 'i' && notes.size === 0, JSON.stringify(waiting) + [...disk.keys()] + (await kinds(s)));
  const at = (ms) => (slow.created + ms).toString(36).padStart(9, '0') + '-R1';
  notes.set('cam.deleted', JSON.stringify([slow.uid, 7]));
  notes.set('cam.wiped', String(slow.created - 90000));
  s = await again();
  await until(() => !notes.size);
  ok('its pieces do not bring it back either, see rescue.js', s.wasDeleted(slow.uid) && s.wasDeleted(at(-90001)) && !s.wasDeleted(at(-89999)) && notes.size === 0, [...notes].join());

  // Refused twice, for a reason that says nothing.
  s = await again();
  fault.put = (row) => (row.type === 'video' ? new DOMException('Unable to store record in object store', 'UnknownError') : null);
  film(s);
  film(s);
  await rest(s);
  ok('refused without a known reason: the gallery stays whole, and the user is told', (await kinds(s)) === 'vvi' && s.status().mode === 'disk' && said.length > 0, (await kinds(s)) + JSON.stringify(s.status()) + said);

  await until(() => said.length > 1);
  ok('the first one is tried again by itself, and the user is told about it too', said.length === 2, String(said));

  // One alone, refused again and again: every answer of the disk in between must not start the count anew.
  s = await again();
  fault.put = () => new DOMException('Unable to store record in object store', 'UnknownError');
  shoot(s, 1, 0);
  await until(() => said.length);
  await rest(s);
  ok('a single capture that is refused is not lost silently', said.length === 1 && s.status().memOnly === 1 && s.status().mode === 'disk', said + JSON.stringify(s.status()));

  // The put is aborted once, the delete gets in between, and the second put runs out of time but lands.
  s = await again();
  let puts = 0;
  fault.put = () => (puts === 1 ? new DOMException('suspended', 'AbortError') : null);
  fault.ms = (op) => (op !== 'put' ? 0 : puts++ ? 1300 : 60);
  const [between] = shoot(s, 1, 0);
  await nap(20);
  await s.del(between);
  let landed = false; // for a moment only: it is deleted right after
  disk.set = (uid, row) => { landed = landed || uid === between; return Map.prototype.set.call(disk, uid, row); };
  await until(() => landed);
  delete disk.set;
  await nap(20);
  s = await again();
  await until(() => !notes.size);
  ok('a write that lands after the delete, although it ran out of time, is gone at the next start', puts === 2 && landed && !disk.has(between) && (await s.count()) === 1, puts + ' ' + landed + ' ' + [...disk.keys()] + ' ' + [...notes]);

  // For rescue.js: is the recording in the gallery?
  const here = [...disk.keys()][0];
  const known = [await s.has(here), await s.has('nothing')];
  fault.dead = true;
  const silent = await s.has(here).catch((x) => x);
  ok('has() does not take "no answer" for "not there"', known.join() === 'true,false' && silent instanceof Error, known + ' ' + silent);

  // A long list, as in a private tab, where every row carries its files.
  s = await again();
  fault.ms = (op) => (op === 'getAll' ? 400 : 0);
  const [listed, counted] = await Promise.all([s.all(), nap(20).then(() => s.count())]);
  ok('a list that takes long is waited for', listed.length === 1 && s.status().mode === 'disk', listed.length + JSON.stringify(s.status()));
  ok('and what waits behind it is no sign of a dead disk', counted === 1 && s.status().mode === 'disk', counted + JSON.stringify(s.status()));

  // While a film is written, everything else has to wait.
  disk.clear();
  s = await again();
  const uids = shoot(s, 4);
  await rest(s);
  s = await again(); // the gallery was not opened yet
  await nap(40);
  fault.ms = (op, row) => (op === 'put' && row.type === 'video' ? 600 : 0);
  film(s);
  await nap(30);
  ok('during a long write the gallery shows what was there before', (await kinds(s)) === 'viiii' && (await s.count()) === 5, (await kinds(s)) + (await s.count()));
  const swapped = await s.replace(uids[0], { blob: file(2000) }).catch((e) => e);
  ok('a better version waits for the write instead of giving up', swapped && swapped.size === 2000, String(swapped));
  await rest(s);
  film(s);
  await nap(30);
  const gone = await s.del(uids[1]).then(() => 'fine', (e) => e.message);
  ok('and so does deleting', gone === 'fine' && !disk.has(uids[1]), gone);
  await rest(s);
  await s.all();
  film(s);
  await nap(30);
  s.clear();
  ok('what was deleted meanwhile does not come back', (await kinds(s)) === '' && (await s.count()) === 0, (await kinds(s)) + (await s.count()));
  await rest(s);

  // The one read at the end of a long job fails.
  const [kept] = shoot(s, 1);
  await rest(s);
  fault.dead = true;
  const e = await s.replace(kept, { blob: file(3000) }).catch((x) => x);
  await s.all(); // now the store runs from memory
  const f = await s.replace(kept, { blob: file(3000) }).catch((x) => x);
  ok('replace() tells "cannot be read now" from "deleted"', e && e.code === 'unread' && f && f.code === 'unread' && s.status().mode === 'memory', String(e) + String(f));
  s = await again();
  await s.del(kept);
  ok('and deleted is null', (await s.replace(kept, { blob: file(3000) })) === null);
  console.debug = debug;
}

// --- a recording whose microphone was taken away for a while: the picture stays with the sound ---
// Safari since iOS 18.4 gives a frame the time of the last sound buffer. Without sound that clock stands still.
{
  const film = (gone, fps, buffer) => {
    const dts = [];
    for (let i = 0, t = -1; i < 40 * fps; i++) {
      const at = i / fps + 0.004;
      const heard = Math.min(at, 20) + Math.max(0, at - 20 - gone);
      t = Math.max(Math.floor(heard / buffer) * buffer, t + 1e-6);
      dts.push(Math.round(t * 600));
    }
    const p = planFrames({ n: dts.length, dts, cts: dts.map(() => 0), key: dts.map((_, i) => (i % 60 ? 0 : 1)), timescale: 600, mediaTime: 0, delay: 0 });
    return { off: Math.max(...p.at.map((x, i) => Math.abs(x - p.raw[i]))), hidden: p.dropped };
  };
  const [long, short, bursts] = [film(10, 30, 1024 / 48000), film(0.5, 30, 1024 / 48000), film(0, 60, 8192 / 48000)];
  ok('ten seconds without sound: a clean cut', long.off < 0.05 && long.hidden > 290 && long.hidden < 310, JSON.stringify(long));
  ok('half a second without sound', short.off < 0.06 && short.hidden < 3, JSON.stringify(short));
  ok('frames that only share a sound buffer all stay', bursts.off < 0.09 && bursts.hidden < 12, JSON.stringify(bursts));
}

// --- the service worker keeps a large file only if it belongs to its build ---
{
  const good = { 'index.html': '<html data-rev="r1">', 'a.bin': 'model', 'b.bin': 'network', 'c.wasm': 'engine' };
  const site = { ...good, 'a.bin': 'the model from before' }; // right after a release
  const at = (p) => 'https://x.test/app/' + p;
  const kept = new Map();
  const cache = { put: async (k, r) => void kept.set(k, await r.arrayBuffer()), match: async (k) => (kept.has(k) ? new Response(kept.get(k)) : undefined), keys: async () => [...kept.keys()].map((url) => ({ url })) };
  const sums = Object.fromEntries(['a.bin', 'b.bin', 'c.wasm'].map((p) => [p, createHash('sha256').update(good[p]).digest('hex')]));
  const extra = { model: 'a.bin', subject: 'b.bin', simd: 'c.wasm', plain: 'c.wasm', sums };
  const code = fs.readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8').replace("'%REV%'", '"r1"').replace("'%CORE%'", '["index.html"]').replace("'%EXTRA%'", JSON.stringify(extra));
  const on = {};
  let there = true; // the cache, by its name
  const self = { registration: { scope: at('') }, location: { origin: 'https://x.test' }, addEventListener: (type, fn) => (on[type] = fn) };
  const answer = async ({ url }) => Object.defineProperty(new Response(site[url.slice(at('').length)]), 'type', { value: 'basic' });
  new Function('self', 'caches', 'fetch', code)(self, { open: async () => cache, match: cache.match, keys: async () => [], has: async () => there, delete: async () => true }, answer);
  const install = () => new Promise((resolve, reject) => on.install({ waitUntil: (p) => p.then(resolve, reject) }));
  await install();
  ok('a file of another build is not stored, the others are', !kept.has(at('a.bin')) && kept.has(at('b.bin')) && kept.has(at('c.wasm')), [...kept.keys()].join(' '));
  const ask = async () => {
    let res;
    on.fetch({ request: { method: 'GET', url: at('a.bin'), mode: 'cors' }, respondWith: (p) => (res = p) });
    const text = await (await res).text();
    await new Promise((r) => setTimeout(r, 50));
    return text + ' | ' + kept.has(at('a.bin'));
  };
  ok('the page gets it, but it is not stored then either', (await ask()) === 'the model from before | false');
  site['a.bin'] = good['a.bin'];
  ok('the right one is stored when it is asked for', (await ask()) === 'model | true');
  there = false;
  ok('no build is left waiting without its files: another one took charge during the installation', await install().then(() => false, () => true));
}

// --- graphics lost while a photo is made: the engine asks for less, then stays off; an update brings it back ---
{
  const kept = new Map();
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  put('localStorage', { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) });
  put('document', { hidden: false });
  put('navigator', { userAgent: 'iOS 26.4' });
  let losses = 0;
  const make = (build = 'a') => {
    const e = new Engine({ log() {}, build, onLost: () => losses++ });
    e.start = async () => false;
    e.ready = true;
    return e;
  };
  /** The context goes while a photo is being merged (or while nothing is done). */
  const lose = (e, merging = true) => {
    e.ready = true;
    if (merging) e._job({ merging });
    e._message({ t: 'lost', why: 'graphics context lost' });
    clearInterval(e.watch);
  };
  let e = make();
  e.wins = 3;
  lose(e, false);
  ok('lost while idle: nobody is to blame, but the app is told', e.strikes === 0 && e.trusted && losses === 1, JSON.stringify([e.strikes, losses]));
  e.rest();
  lose(e);
  ok('lost in the background and reported afterwards: not counted either', e.strikes === 0, String(e.strikes));
  e._message({ t: 'colour' });
  lose(e);
  ok('lost while a photo was made: not trusted any more', e.strikes === 1 && !e.trusted && make().strikes === 1, String(e.strikes));
  lose(e);
  ok('twice: remembered for the next start', make().strikes === 2, String(make().strikes));
  ok('a new version of the app tries again', make('b').strikes === 0);
  const two = kept.get('cam.engine.v1').replace('"build":"b"', '"build":"a"').replace('"strikes":0', '"strikes":2').replace(/"at":\d+/, '"at":' + Date.now());
  const with_ = (change, agent = 'iOS 26.4') => { kept.set('cam.engine.v1', change(two)); navigator.userAgent = agent; return make().strikes; };
  ok('so does a new version of iOS, and a month', with_((m) => m) === 2 && with_((m) => m, 'iOS 26.5') === 0 && with_((m) => m.replace(/"at":\d+/, '"at":' + (Date.now() - 31 * 86400000))) === 0);
  // The page side of the portrait worker, without its imports (they need the build).
  const text = fs.readFileSync(new URL('../src/subject/index.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace('export class', 'return class');
  let shown = () => {};
  document.addEventListener = (name, f) => (shown = f);
  const Portraits = new Function('stillCounts', 'personMask', 'addEventListener', text)(() => true, null, () => {});
  const p = new Portraits({ log() {} });
  p._settle = () => {};
  p.photos = 1;
  const gone = () => p._message({ t: 'failed', id: 1, why: 'graphics context lost', fatal: true });
  document.hidden = true;
  shown();
  document.hidden = false;
  shown();
  gone();
  ok('portrait: a context lost in the background is not held against this phone', p.strikes === 0, String(p.strikes));
  p._message({ t: 'done', id: 1 });
  gone();
  ok('portrait: lost on the screen, it is', p.strikes === 1 && !p.proven, String(p.strikes));
  for (const k of ['localStorage', 'document']) delete globalThis[k];
  if (nav) Object.defineProperty(globalThis, 'navigator', nav);
  else delete globalThis.navigator;
}

// --- the darkroom of main.js: what becomes of a photo when files cannot be written ---
// The real lines of main.js, with stand-ins for the engines, the store and the page's encoder.
{
  const all = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const cut = (from, to) => {
    const a = all.indexOf(from), b = all.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error('main.js has changed: ' + (a < 0 ? from : to));
    return all.slice(a, b);
  };
  const code = cut('const darkroom = {', 'function showWorking') + cut('async function encodePhoto', '/**\n * Hand a freshly') + cut('function develop(', 'const PATIENCE_MS') + cut('const PATIENCE_MS', '/** Resolves when the app is on the screen').replace('PORTRAIT_MS = 8000', 'PORTRAIT_MS = 60');
  const jpg = { size: 1e6 };
  /** ways: what the page's encoder does, one after the other ('bad' = no file); then it works. */
  const run = async ({ ways = [], mode = 'photo', opt = {}, ...more }) => {
    const seen = { filed: [], toasts: [], asked: 0 };
    const canvas = { width: 400, height: 300, black: !!more.black };
    const names = {
      document: { hidden: false }, state: { jpegQ: 0.9, mode }, engine: { ready: false, trusted: false, clear() {} }, camera: { front: false, delivers: !!more.back, queued: 0 }, $: () => 'preview', video: 'live', portraying: 0, lostAt: -Infinity, mutedAt: -Infinity, SCENE: {}, APP: 'x', MAX_WAITING: 2, LIGHT: 0.5,
      portraits: { proven: more.proven !== false, able: true, photo: async () => (seen.asked++, more.portrait || null) },
      store: { add: (r) => (seen.filed.push(r), { uid: 'u' }), replace: async (uid, r) => (seen.filed.push(r), r) },
      canvasToBlob: async (c) => { if (ways.shift() === 'bad') throw new Error('Could not encode image'); return c.black || more.crushed ? { size: 1900, black: true } : jpg; },
      jpegSize: async () => ({ w: canvas.width, h: canvas.height }),
      // black: what the canvas has turned into; dark: there was nothing to see in the first place
      graySquare: (from) => [from === 'preview' ? (more.dark ? 0 : more.dim || 90) : from.black ? 0 : more.dim || 90],
      createImageBitmap: async (blob) => { if (more.blind) throw new Error('no memory'); return { black: blob.black, close() {} }; }, frameParams: () => ({}), grab: () => ({ width: 400, height: 300, black: more.back === 'black' }), withExif: async (b) => b, makeThumb: async () => null, withTimeout: (p) => p,
      portraitStill: async () => ({ coverage: 0.5, applied: true }), toast: (t) => seen.toasts.push(t), errText: (e) => e.message, sleep: async () => {}, frames: async () => {}, onScreen: async () => {},
      applyMatrix() {}, freeCanvas() {}, showInstant() {}, showWorking() {}, refreshGalleryButton() {}, log() {}, perf() {},
    };
    const { develop, darkroom } = new Function(...Object.keys(names), code + '\nreturn { develop, darkroom };')(...Object.values(names));
    develop(canvas, mode, opt);
    await darkroom.idle();
    return { ...seen, left: darkroom.pending + darkroom.waiting };
  };
  const made = { blob: jpg, thumb: null, w: 400, h: 300, kind: 'found' };
  const late = (value) => ({ result: new Promise((r) => setTimeout(r, 20, value)) });
  const lost = (s) => s.toasts.some((t) => /^Could not save/.test(t));
  const show = (s) => JSON.stringify([s.filed.length, s.asked, s.left, s.toasts]);

  let s = await run({ ways: ['bad'], opt: { shot: late(made) } });
  ok('plain frame lost: the photo of the engine is stored', s.filed.length === 1 && !lost(s) && s.left === 0, show(s));
  s = await run({ ways: ['bad'], opt: { shot: late(null) } });
  ok('both lost: the user is told', s.filed.length === 0 && lost(s) && s.left === 0, show(s));
  s = await run({ ways: ['bad'], mode: 'portrait', portrait: made, opt: { portrait: 0.5, shot: late(null) } });
  ok('plain portrait lost: the portrait worker is asked all the same', s.asked === 1 && s.filed.length === 1 && !lost(s) && s.left === 0, show(s));
  s = await run({ ways: ['good', 'bad'], mode: 'portrait', opt: { portrait: 0.5 } });
  ok('older portrait: stored plain, the blurred file fails: nobody is told that the photo is lost', s.filed.length === 1 && !lost(s) && s.toasts.length === 1 && s.left === 0, show(s));
  s = await run({ ways: ['bad', 'bad'], mode: 'portrait', opt: { portrait: 0.5 } });
  ok('older portrait: neither can be written: the user is told', s.filed.length === 0 && lost(s) && s.left === 0, show(s));

  // --- iOS ends its graphics process: every canvas is black, and nothing says so ---
  const black = { size: 1900, black: true };
  const said = (s, what) => s.toasts.some((t) => what.test(t));
  s = await run({ black: true });
  ok('emptied canvas, camera down: no black photo, and the user is told', s.filed.length === 0 && said(s, /^Could not save.*take it again/) && s.left === 0, show(s));
  s = await run({ black: true, back: 'black' });
  ok('the camera shows nothing either: the same', s.filed.length === 0 && lost(s), show(s));
  s = await run({ black: true, back: true });
  ok('the camera is there: a new picture is taken, and the user is told', s.filed.length === 1 && !s.filed[0].blob.black && said(s, /a moment later/) && !lost(s), show(s));
  s = await run({ black: true, dark: true });
  ok('a covered lens: the black photo is what was asked for', s.filed.length === 1 && s.filed[0].blob.black && !s.toasts.length, show(s));
  s = await run({ black: true, opt: { matrix: [1] }, mode: 'photo' });
  ok('emptied canvas under a filter: noticed before the filter makes it grey', s.filed.length === 0 && lost(s), show(s));
  s = await run({ dim: 30, crushed: true, opt: { matrix: filterMatrix('noir') } });
  ok('a dim room in Noir is black, and is stored', s.filed.length === 1 && !s.toasts.length, show(s));
  s = await run({ dim: 90, crushed: true, opt: { matrix: filterMatrix('noir') } });
  ok('but not when there was more light than that', s.filed.length === 0 && lost(s), show(s));
  s = await run({ crushed: true, blind: true });
  ok('a small file that cannot be looked at: stored, the canvas is still there', s.filed.length === 1 && !s.toasts.length, show(s));
  s = await run({ black: true, blind: true });
  ok('the same with an emptied canvas: not stored', s.filed.length === 0 && lost(s), show(s));
  s = await run({ black: true, opt: { shot: late(made) } });
  ok('emptied canvas, but the engine has the photo: that one is stored', s.filed.length === 1 && !s.filed[0].blob.black && !lost(s), show(s));
  s = await run({ opt: { shot: late({ ...made, blob: black }) } });
  ok('the engine hands over a black file: the plain frame stays', s.filed.length === 1 && !s.filed[0].blob.black, show(s));
  s = await run({ black: true, mode: 'night' , back: true });
  ok('night: a new single frame is no night photo, so the user is told', s.filed.length === 0 && lost(s), show(s));
  s = await run({ black: true, mode: 'portrait', opt: { portrait: 0.5 }, portrait: { ...made, blob: black } });
  ok('black portrait of an emptied canvas: not stored, and the user is told', s.filed.length === 0 && lost(s) && s.left === 0, show(s));
  s = await run({ mode: 'portrait', opt: { portrait: 0.5 }, portrait: { ...made, blob: black } });
  ok('black portrait, the plain frame is there: the older effect', s.filed.length === 2 && s.filed.every((f) => !f.blob.black) && !lost(s), show(s));
  s = await run({ mode: 'portrait', proven: false, black: true, opt: { portrait: 0.5 }, portrait: made });
  ok('no portrait work is started for a picture that is gone', s.filed.length === 0 && s.asked === 0 && lost(s), show(s));
  let dropped = 0;
  s = await run({ mode: 'portrait', proven: false, opt: { portrait: 0.5, shot: { result: new Promise(() => {}), drop: () => dropped++ } }, portrait: made });
  ok('the photo engine takes too long: its work is given up before the portrait worker starts', dropped === 1 && s.asked === 1, dropped + show(s));

  // --- a tap that came before the camera was ready ---
  const wait = async (lumas, during = () => {}) => {
    const out = { shots: 0, looks: 0 };
    let clock = 0;
    const classes = new Set(['tapped']);
    const camera = { track: {}, queued: 0 };
    const names = {
      camera, out, video: {}, SETTLE_MS: 600, performance: { now: () => clock }, document: { body: { classList: { remove: (c) => classes.delete(c) } } }, capturing: () => false, log() {}, nextFrame: async () => {},
      onShutter: () => out.shots++, meanLuma: () => lumas[Math.min(out.looks++, lumas.length - 1)], sleep: async (ms) => { clock += ms; during(camera, api, clock); },
    };
    const api = new Function(...Object.keys(names), 'let openedAt = 0, tapWaiting = 1, settling = null;' + cut('async function takeWaiting', 'function afterCameraReady') + 'return { takeWaiting, dropTap, left: () => [tapWaiting, settling] };')(...Object.values(names));
    await api.takeWaiting();
    return { ...out, clock, left: JSON.stringify(api.left()), grey: classes.size };
  };
  // --- the camera goes down with the graphics ---
  const together = async (steps, o = {}) => {
    let clock = 0;
    const opened = [];
    const timers = [];
    const hidden = { hidden: true };
    const camera = { track: { muted: false, readyState: 'live' }, opening: false, get delivers() { return !this.track.muted; } };
    const names = {
      camera, document: { hidden: false }, performance: { now: () => clock }, log() {}, $: () => hidden, use: {}, started: true, busy: false, session: null, nativeOpen: false, cameraBack() {},
      galleryOpen: () => !!o.gallery, settingsOpen: () => false, openCamera: (...a) => opened.push([clock, ...a]),
      setTimeout: (fn, ms) => timers.push({ fn, at: clock + ms }), clearTimeout: () => void timers.splice(0),
    };
    const api = new Function(...Object.keys(names), 'let reviveTimer = 0, reviveTries = 0, mutedAt = -Infinity, lostAt = -Infinity, hurriedAt = -Infinity, backAt = -Infinity;' + cut('function reviveCamera(', 'function showStart') + 'return { lost: graphicsLost, mute: () => { if (!hurry()) reviveCamera(3000); }, back: () => { backAt = performance.now(); } };')(...Object.values(names));
    for (; clock <= 60000; clock += 50) {
      for (const [at, what] of steps) if (at === clock) {
        if (what === 'lost' || what === 'back') api[what]();
        else { camera.track.muted = what === 'mute'; if (what === 'mute') api.mute(); }
      }
      for (const t of timers.splice(0)) t.at <= clock ? t.fn() : timers.push(t);
    }
    return opened;
  };
  let o = await together([[1000, 'mute'], [2000, 'lost']]);
  ok('camera and graphics down: opened again at once', o.length === 1 && o[0][0] === 2250 && o[0][2] === true, JSON.stringify(o));
  o = await together([[1000, 'lost'], [1300, 'mute']]);
  ok('the other way round as well', o.length === 1 && o[0][0] === 1550, JSON.stringify(o));
  o = await together([[1000, 'mute']]);
  ok('a call: the camera alone is interrupted, so three seconds as before', o.length === 1 && o[0][0] === 4000 && !o[0][2], JSON.stringify(o));
  o = await together([[1000, 'lost'], [1300, 'mute'], [1400, 'unmute']]);
  ok('back by itself: left alone', o.length === 0, JSON.stringify(o));
  o = await together([[1000, 'lost'], [1300, 'mute'], [5000, 'lost'], [5100, 'mute']]);
  ok('only once in a while', o.length === 2 && o[1][0] === 8100 && !o[1][2], JSON.stringify(o));
  o = await together([[1000, 'back'], [1100, 'mute'], [1200, 'lost']]);
  ok('lost in the background and reported on the return: no hurry', o.length === 1 && o[0][0] === 4100 && !o[0][2], JSON.stringify(o));
  o = await together([[1000, 'mute'], [1100, 'lost']], { gallery: true });
  ok('also behind the gallery', o.length === 1 && o[0][0] === 1350, JSON.stringify(o));

  let w = await wait([20, 60, 100, 130, 130, 130, 130]);
  ok('it is taken once the brightness stays the same', w.shots === 1 && w.looks === 6 && w.left === '[0,null]' && !w.grey, JSON.stringify(w));
  w = await wait([10, 60, 10, 60, 10, 60, 10, 60, 10, 60, 10, 60]);
  ok('and at the latest after 0.6 s', w.shots === 1 && w.clock >= 600 && w.clock < 700, JSON.stringify(w));
  w = await wait([50], (camera, api, at) => at === 80 && api.dropTap());
  ok('dropped meanwhile: no photo', w.shots === 0 && w.left === '[0,null]' && !w.grey, JSON.stringify(w));
  w = await wait([50], (camera) => { camera.track = {}; camera.queued = 1; });
  ok('the camera is opened once more: the tap waits for that one', w.shots === 0 && w.left === '[1,null]' && w.grey === 1, JSON.stringify(w));
}

// --- photo engine: what is noise, and what has moved further than the search reaches (t14 has a picture of it) ---
{
  const code = (d) => Math.min(255, Math.round(Math.sqrt(8 * d) * 255)); // mean difference in a block, the way the statistics carry it
  /** Blocks of one brightness. d: mean difference by noise; the last ones, a share of `moved`, show something else than before. */
  const step = (light, d, moved = 0, n = 300) =>
    Array.from({ length: n }, (_, i) => {
      const k = 0.7 + (0.6 * ((i * 37) % n)) / n;
      return i < n * (1 - moved) ? [code(d * k), code((d * k) / 5), code(d * k * 0.6), light] : [code(0.07 * k), code(0.05 * k), code(0.03 * k), light];
    }).flat();
  const fine = (...steps) => noiseLevels(Uint8Array.from(steps.flat())).map((row) => row[0]);
  const said = (v) => v.map((x) => x.toFixed(4)).join(' ');
  const alone = fine(step(200, 0.004))[6];
  const train = fine(step(48, 0, 1), step(80, 0, 1), step(110, 0, 1), step(200, 0.004)); // a quiet sky above houses that fly past
  ok('what moves too far is not taken for noise', train.every((v) => v <= alone * 1.01), said(train));
  const swung = fine(step(48, 0, 1), step(110, 0, 1), step(200, 0, 1));
  ok('not even when nothing stands still', swung.every((v) => v < 0.01), said(swung));
  const dark = fine(step(20, 0.018), step(110, 0.008), step(200, 0.0025));
  ok('much noise in the dark and little in the light: both stay as they are', near(dark[0], 0.0214, 0.002) && near(dark[3], 0.0095, 0.001) && near(dark[6], 0.003, 0.0005), said(dark));
  const crowd = fine(step(20, 0.018, 0.5), step(110, 0.008, 0.4), step(200, 0.0025));
  ok('also while something moves in front of it', near(crowd[0], 0.0195, 0.003) && near(crowd[3], 0.009, 0.0015), said(crowd));

  // The phone is not held still yet when the first two frames are taken: then the next one has to tell, or all others would be refused as well.
  const [moving, still] = [[step(48, 0, 1), step(110, 0, 1)], [step(48, 0.016), step(110, 0.012)]].map((s) => Uint8Array.from(s.flat()));
  const pairs = [moving, still, moving];
  let asked = 0;
  const g = {
    compile: (key) => key,
    texture: (w, h) => ({ w: Math.round(w), h: Math.round(h) }),
    upload: () => ({}),
    pass: (key, to) => { if (to) to.by = key; },
    free() {},
    read: async (t) => (t.by === 'stats' ? pairs[asked++] : new Uint8Array(t.w * t.h * 4).fill(t.by === 'mean' ? (asked > 1 ? 255 : 0) : 100)), // mean: how far the pair can be trusted
  };
  const b = new Burst(g, { w: 960, h: 1280, rect: { x: 0, y: 0, w: 960, h: 1280 } });
  b.begin(b.split({}));
  const got = [];
  for (let i = 0; i < 3; i++) { await b.add(b.split({})); got.push(b.sigma[1][0].toFixed(3) + (b.grain > 0 ? ' measured' : ' not known')); }
  ok('a first pair that tells nothing about noise: measured again, and only then', got.join() === '0.006 not known,0.019 measured,0.019 measured' && asked === 2, got.join() + ' ' + asked);

  // A quiet sky, and below it something dark and noisy that flies past: what the frames tell about the sky is no limit for the noise below.
  let merged = false;
  const part = (t, sky, below) => Uint8Array.from({ length: t.w * t.h * 4 }, (_, i) => (i < (t.w * t.h * 4) / 3 ? sky : below));
  const chance = (t) => part(t, 255, 0).map((v, i) => ((i >> 2) % 41 ? v : 255)); // a few places agree all the same
  const what = { stats: () => still, mean: chance, small: (t) => part(t, 205, 70), band: (t) => (merged ? part(t, code(0.4 / 255), code(3.2 / 255)) : part(t, code(0.9 / 255), code(0.3 / 255))) };
  const g2 = { ...g, data() {}, resize() {}, read: async (t) => what[t.by](t) };
  const c = new Burst(g2, { w: 960, h: 1280, rect: { x: 0, y: 0, w: 960, h: 1280 } });
  c.begin(c.split({}));
  await c.add(c.split({}));
  merged = true;
  const { noise } = await finish(g2, c.result());
  ok('something noisy that flies past below a quiet sky: smoothed like a single frame', near(noise.y[2][0] * 255, 4, 0.4) && near(noise.y[6][0] * 255, 0.8, 0.15), said(noise.y.map((row) => row[0])));
  ok('a brightness that hardly occurs has the noise of the next one', near(noise.y[7][0] * 255, 0.8, 0.15), said(noise.y.map((row) => row[0])));
}

// --- the file of a photo: as large as it should be, also when iOS writes a PNG instead (WebKit bug 335617) ---
{
  const [w, h] = [400, 300];
  const png = (w, h) => [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255, 8, 6, 0, 0, 0];
  const jpg = (w, h) => [0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0];
  const write = async (type, head) => {
    const file = new Blob([Uint8Array.from(head), new Uint8Array(5000)], { type });
    const made = await jpeg({ convertToBlob: async () => file }, w, h, 0.9, { created: 1e12 }).catch((e) => e.message);
    return made === file ? 'as it is' : made instanceof Blob ? 'with its date' : made;
  };
  const all = [await write('image/jpeg', jpg(w, h)), await write('image/png', png(w, h)), await write('image/jpeg', jpg(1, 1)), await write('image/png', png(1, 1))];
  ok('a JPEG gets its date, a PNG is kept, one pixel is refused', all.join() === 'with its date,as it is,Could not encode image,Could not encode image', all.join());
}

// --- which rear camera "Automatic" is ---
{
  const cam = (deviceId, label, min = 1, facing = 'environment', size = null) => ({ deviceId, label, getCapabilities: () => ({ facingMode: [facing], zoom: { min, max: 10 }, ...(size && { width: { min: 1, max: size[0] }, height: { min: 1, max: size[1] } }) }) });
  const front = cam('f', 'Front Camera', 1, 'user');
  const [triple, dualWide] = [cam('t', 'Back Triple Camera', 0.5), cam('dw', 'Back Dual Wide Camera', 0.5)];
  const [uw, dual, wide, tele] = [cam('uw', 'Back Ultra Wide Camera'), cam('d', 'Back Dual Camera'), cam('w', 'Back Camera'), cam('te', 'Back Telephoto Camera')];
  const best = (name, list, open, want) => ok('rear camera: ' + name, bestRear(list, open) === want, bestRear(list, open));
  best('iPhone 11', [front, dualWide, uw, wide], 'uw', 'dw');
  const [full, less] = [[4032, 3024], [3840, 2160]];
  const sized = (c, min, size) => cam(c.deviceId, c.label, min, 'environment', size);
  const eleven = (both) => [front, sized(dualWide, 0.5, both), sized(uw, 1, full), sized(wide, 1, full)];
  best('only the main lens alone has 12 MP: that one', eleven(less), 'uw', 'w');
  best('also when it began with both lenses, in Video', eleven(less), 'dw', 'w');
  best('both lenses with 12 MP', eleven(full), 'uw', 'dw');
  best('three lenses count for more than pixels', [front, sized(triple, 0.5, less), sized(dualWide, 0.5, less), sized(uw, 1, full), sized(dual, 1, less), sized(wide, 1, full), sized(tele, 1, full)], 't', 't');
  best('three lenses', [front, triple, dualWide, uw, dual, wide, tele], 'uw', 't');
  best('one lens', [front, wide], 'w', 'w');
  best('main and telephoto lens', [front, dual, wide, tele], 'd', 'd');
  best('main and telephoto lens, main one open', [front, dual, wide, tele], 'w', 'w');
  best('telephoto lens alone', [front, dual, wide, tele], 'te', 'w');
  best('ultra-wide and main lens, no camera with both', [front, uw, wide], 'uw', 'w');
  best('the same, main lens open', [front, uw, wide], 'w', 'w');
  best('names in Chinese', [cam('f', '\u524d\u7f6e\u76f8\u673a', 1, 'user'), cam('uw', '\u540e\u7f6e\u8d85\u5e7f\u89d2\u76f8\u673a'), cam('w', '\u540e\u7f6e\u76f8\u673a')], 'uw', 'w');
  best('no names', [front, cam('uw', ''), cam('w', '')], 'uw', 'w');
  best('cameras that do not say what they can', [{ deviceId: 'a', label: 'Back Ultra Wide Camera' }, { deviceId: 'b', label: 'Back Camera' }], 'a', '');
  best('empty list', [], 'uw', '');

  // The opening itself: getUserMedia and the list are played, the rest is the real camera.js.
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const run = async ({ list = [front, dualWide, uw, wide], give, pan = false, facing = 'environment', saved = '', noList = false, twice = false }) => {
    const kept = {};
    let lists = 0;
    const asked = [];
    let live = 0;
    const stream = (d) => {
      live++;
      const track = { label: d.label, stop: () => live--, getCapabilities: d.getCapabilities, getSettings: () => ({ deviceId: d.deviceId, facingMode: d.getCapabilities().facingMode[0] }) };
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    };
    const mediaDevices = {
      getSupportedConstraints: () => ({ zoom: true, pan }),
      enumerateDevices: () => (lists++, noList ? new Promise(() => {}) : Promise.resolve(list.map((d) => ({ ...d, kind: 'videoinput' })))),
      getUserMedia: async ({ video }) => {
        const id = video.deviceId ? video.deviceId.ideal : '';
        asked.push(id);
        return stream(give(id, asked.length));
      },
    };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'test', mediaDevices } });
    const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => (kept[k] = v), removeItem: (k) => delete kept[k] } });
    const later = () => (kept['cam.rear'] || '').split(' ')[0];
    const c = new Camera({});
    try {
      keepRear(saved);
      const o = { facing, width: 4032, height: 3024, fps: 30 };
      const first = await c._ask(constraints(o), 0, null);
      const s = await c._rightLens(first, o, 0);
      if (twice) await c._rightLens(await c._ask(constraints(o), 0, null), o, 0);
      return { id: s.getVideoTracks()[0].getSettings().deviceId, asked: asked.join(), live, next: (constraints(o).deviceId || {}).ideal || '', later: later(), ...(noList && { lists }) };
    } catch (e) {
      const r = { error: e.name, asked: asked.join(), live, later: later() };
      if (twice) await c._rightLens(stream(dualWide), { facing }, 0); // the camera comes after all
      return twice ? { ...r, then: later() } : r;
    } finally {
      keepRear('');
      if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
      else delete globalThis.localStorage;
      Object.defineProperty(globalThis, 'navigator', real);
    }
  };
  const all = { dw: dualWide, uw, w: wide };
  const ios = (id) => all[id] || uw;
  const is = (name, r, want) => ok(name, JSON.stringify(r) === JSON.stringify(want), JSON.stringify(r));
  is('first start: opened a second time with the right one, the first is let go', await run({ give: ios }), { id: 'dw', asked: ',dw', live: 1, next: 'dw', later: 'dw' });
  is('known: opened once', await run({ give: ios, saved: 'dw' }), { id: 'dw', asked: 'dw', live: 1, next: 'dw', later: 'dw' });
  is('known, but the id has changed: found again', await run({ give: ios, saved: 'old' }), { id: 'dw', asked: 'old,dw', live: 1, next: 'dw', later: 'dw' });
  is('asked for but not given: not tried with every start', await run({ give: () => uw }), { id: 'uw', asked: ',dw', live: 1, next: 'uw', later: 'uw' });
  is('the better one does not start: back to the first, the next start tries again', await run({ give: (id) => { if (id === 'dw') throw Object.assign(new Error('x'), { name: 'NotReadableError' }); return ios(id); } }), { id: 'uw', asked: ',dw,uw', live: 1, next: 'uw', later: '' });
  const refuses = (name) => (id) => { if (id === 'dw') throw Object.assign(new Error('x'), { name }); return ios(id); };
  is('the better one hangs: the next start takes the first; if it comes late after all, it is kept', await run({ give: refuses('TimeoutError'), twice: true }), { error: 'TimeoutError', asked: ',dw', live: 0, later: 'uw', then: 'dw' });
  is('refused: nothing is written down', await run({ give: refuses('NotAllowedError') }), { error: 'NotAllowedError', asked: ',dw', live: 0, later: '' });
  is('a list that never comes is waited for once', await run({ give: ios, noList: true, twice: true }), { id: 'uw', asked: ',', live: 2, next: '', later: '', lists: 1 });
  is('right at once: no second opening', await run({ give: () => dualWide }), { id: 'dw', asked: '', live: 1, next: 'dw', later: 'dw' });
  is('other browsers: as before', await run({ give: ios, pan: true }), { id: 'uw', asked: '', live: 1, next: '', later: '' });
  is('front camera: as before', await run({ give: () => front, facing: 'user', saved: 'dw' }), { id: 'f', asked: '', live: 1, next: '', later: 'dw' });
}

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
