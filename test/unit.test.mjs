// Pure-logic unit tests (no browser).
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { rollFromOrientation } from '../src/level.js';
import { matchOrientation } from '../src/sysstill.js';
import { safeLink } from '../src/qr.js';
import { load, DEFAULTS } from '../src/settings.js';
import { filterMatrix, isIdentity, cropRect, aspectValue, cssFilter, applyMatrix } from '../src/frame.js';
import { fmtTime, fmtBytes, even } from '../src/util.js';
import { planFrames } from '../src/tidy.js';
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
    Object.assign(s.LIMITS, { open: 150, read: 150, list: 900, write: 900 });
    said = [];
    s.init({ onNotice: (m) => said.push(m) });
    return s;
  };
  const again = () => (closed(), Object.assign(fault, { put: () => null, ms: () => 0 }), start());
  const rest = async (s) => { await s.settled(); await nap(40); };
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

  // A long list, as in a private tab, where every row carries its files.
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
  const self = { registration: { scope: at('') }, location: { origin: 'https://x.test' }, addEventListener: (type, fn) => (on[type] = fn) };
  const answer = async ({ url }) => Object.defineProperty(new Response(site[url.slice(at('').length)]), 'type', { value: 'basic' });
  new Function('self', 'caches', 'fetch', code)(self, { open: async () => cache, match: cache.match, keys: async () => [], delete: async () => true }, answer);
  await new Promise((resolve, reject) => on.install({ waitUntil: (p) => p.then(resolve, reject) }));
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
}

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
