// Group 13: Enhance. The path of the camera and the job itself (plain Node), the picture against a known truth, and the button in the viewer.
//   node test/t13.mjs [path] [job] [row] [picture] [app]   only these parts
import { startServer, stopServer, launch, open, ready, waitIdle, check, summary, BASE } from './h.mjs';
import { Path, STILL, then, inverse, fit } from '../src/video/path.js';

const parts = process.argv.slice(2);
const wanted = (part) => !parts.length || parts.includes(part);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const say = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : k === 'times' ? undefined : v));
/** Playwright waits for ever for a page whose main thread is blocked, whatever the time limit. This does not. */
function watch(page, most = 25000) {
  let asked = 0;
  setInterval(async () => {
    if (asked && Date.now() - asked > most) {
      check('the page answers', false, 'silent for ' + most / 1000 + ' s');
      process.exit(1); // Chrome goes with it
    }
    if (asked) return;
    asked = Date.now();
    await page.evaluate(() => 1).catch(() => {});
    asked = 0;
  }, 1000).unref();
}

if (wanted('path')) {
  console.log('E1 the path of the camera');
  const W = 1920, H = 1080, N = 180;
  const corners = [[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]];
  const on = (m, [x, y]) => [m.a * x - m.b * y + m.x, m.b * x + m.a * y + m.y];
  /** Restlessness of a list of pictures: change of speed in the corners, in pixels per frame. */
  const jerk = (list) => {
    let s = 0, n = 0;
    for (let i = 17; i < list.length - 1; i++) for (const c of corners) { const [a, b, d] = [i - 1, i, i + 1].map((k) => on(list[k], c)); s += (a[0] - 2 * b[0] + d[0]) ** 2 + (a[1] - 2 * b[1] + d[1]) ** 2; n++; }
    return Math.sqrt(s / n);
  };
  const follow = (f, noise = 0.05) => {
    const camera = Array.from({ length: N }, (_, i) => { const [x, y, a] = f(i / 30, i); return { a: Math.cos(a), b: Math.sin(a), x, y }; });
    let seed = 5;
    const r = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1) * noise;
    const p = new Path(W, H, { look: 15 }), views = [];
    const take = () => { for (let v; (v = p.next()); ) views.push(v); };
    camera.forEach((c, i) => { const m = i ? then(inverse(camera[i - 1]), c) : STILL; p.add(i ? { ...m, x: m.x + r(), y: m.y + r() } : m); take(); });
    p.ended = true;
    take();
    const seen = views.map((v, i) => then(camera[i], v));
    let beyond = -1e9;
    for (const v of views) for (const c of corners) { const [x, y] = on(v, c); beyond = Math.max(beyond, Math.abs(x) - W / 2, Math.abs(y) - H / 2); }
    return { views, seen, beyond, calmer: jerk(camera) / Math.max(1e-9, jerk(seen)), zoom: Math.max(...views.map((v) => v.zoom)) };
  };
  const hand = (t) => [9 * Math.sin(4.4 * t) + 5 * Math.sin(11 * t) + 1.5 * Math.sin(31 * t), 8 * Math.sin(5.1 * t + 1) + 4 * Math.sin(12 * t) + 1.2 * Math.sin(36 * t), 0.004 * Math.sin(5 * t) + 0.001 * Math.sin(19 * t)];
  let r = follow(() => [0, 0, 0], 0.11); // errors as large as the worst ones measured on noisy frames
  check('a tripod shot is not touched at all', r.views.length === N && r.views.every((v) => v.a === 1 && v.b === 0 && v.x === 0 && v.y === 0 && v.zoom === 1), say(r.views.find((v) => v.zoom !== 1 || v.x)));
  r = follow(hand);
  check('an unsteady hand: at least eight times calmer', r.calmer >= 8, r.calmer.toFixed(1));
  check('it never reaches beyond the picture and cuts off 10 % at most', r.beyond < 0.01 && r.zoom <= 1 / 0.9 + 1e-6, say({ beyond: r.beyond, zoom: r.zoom }));
  r = follow((t, i) => { const h = hand(t); return [h[0] + 10 * i, h[1], h[2]]; });
  const speed = r.seen.slice(20).map((m, k) => m.x - r.seen[k + 19].x);
  const change = Math.max(...speed.slice(1).map((v, k) => Math.abs(v - speed[k])));
  check('a pan stays a pan: evenly, never standing still', r.beyond < 0.01 && speed.every((v) => v > 5 && v < 13) && change < 0.5 && r.calmer > 6, say({ slowest: Math.min(...speed), fastest: Math.max(...speed), change, calmer: r.calmer }));
  const bend = (t, a, b) => { const k = Math.min(1, Math.max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };
  const moved = [[0.026, 2.3, 0], [0.087, 2.5, 0], [0.05, 2.5, 40]].map(([turn, until, x]) => follow((t) => [x * bend(t, 2, until), 0, turn * bend(t, 2, until)]).beyond);
  check('a resting camera that is turned: never beyond the picture either', moved.every((b) => b < 0.1), say(moved));
  const t = { n: 60 * 34, x: [], y: [], dx: [], dy: [], w: [] };
  const real = { a: 1.002, b: 0.003, x: 4.2, y: -2.5 };
  for (let j = 0; j < 34; j++) for (let k = 0; k < 60; k++) {
    const x = (k + 0.5) * 32 - W / 2, y = (j + 0.5) * 32 - H / 2, p = on(real, [x, y]), other = k > 14 && k < 40 && j > 2; // a subject that fills 40 % moves on its own
    t.x.push(x); t.y.push(y); t.dx.push(other ? 13 : p[0] - x + 0.1 * Math.sin(k * 7 + j)); t.dy.push(other ? 3 : p[1] - y + 0.1 * Math.cos(k * 5 + j)); t.w.push(1);
  }
  const m = fit(t).m;
  const off = Math.max(...corners.map((c) => Math.hypot(on(m, c)[0] - on(real, c)[0], on(m, c)[1] - on(real, c)[1])));
  check('a large moving subject does not count as a movement of the camera', off < 0.15, off.toFixed(3) + ' px');

  // iPhones record HDR as HEVC Main 10; the transfer curve is 18 (HLG), elsewhere also 16 (PQ).
  const { examine } = await import('../src/enhance.js?hdr'); // a copy of its own, whatever others put in the place of its parts
  const { videoEntry, colrNclx, wrapMp4 } = await import('../src/mp4io.js');
  const nine = Array(9).fill(1), avc = Uint8Array.of(1, 100, 0, 40, 255, 224), hevc = (profile) => Uint8Array.from({ length: 23 }, (_, i) => ({ 0: 1, 1: profile, 2: 0x60, 12: 120 })[i] || 0);
  const film = ([codec, description, transfer]) => wrapMp4([{ type: 'video', timescale: 90000, width: 1920, height: 1080, entry: videoEntry({ codec, width: 1920, height: 1080, description, colr: colrNclx(9, transfer, 9, false) }), size: nine, key: nine, dur: nine.map(() => 3000), off: nine.map((_, i) => i) }], new Blob([Uint8Array.from(nine)]));
  const answers = await Promise.all([['avc1', avc, 16], ['avc1', avc, 18], ['hvc1', hevc(2), 1], ['hvc1', hevc(1), 1], ['avc1', avc, 1]].map((x) => examine(film(x)).then(() => 'accepted', (e) => e.message)));
  check('HDR is refused, by its curve or by its codec, and nothing else', answers.every((a, i) => /^HDR videos cannot/.test(a) === i < 3), say(answers));
}

if (wanted('job')) {
  console.log('E7 the job itself, with stand-ins for codecs and graphics');
  const { film, job, fault, seen } = await import('./standins.mjs');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const brief = (r) => say({ error: r.error, pictures: r.pictures.length, late: r.late, stats: r.stats });
  const whole = (r, n) => r.pictures.length === n && r.pictures.every((p, i) => p === i) && r.late < 0.0005;
  let blob = film(120);
  fault.swallowed.add(0).add(40);
  let r = await job(blob);
  check('pictures the decoder leaves out are missing, all others are there at their own time', r.pictures.length === 118 && !r.pictures.includes(40) && r.late < 0.0005 && !!r.first, brief(r));
  blob = film(300);
  fault.damaged.add(40);
  r = await job(blob);
  check('a damaged picture: it goes on at the next key frame', r.pictures.length === 280 && r.pictures[40] === 60 && r.late < 0.0005, brief(r));
  blob = film(120, { every: 60 });
  fault.damaged.add(10);
  r = await job(blob);
  check('a film of which much cannot be read is not replaced', /too many/.test(r.error), brief(r));

  blob = film(150);
  let left = 0;
  fault.pace = 5; // the decoder is what the job waits for
  fault.before = (codec, n) => { if (codec instanceof VideoDecoder && n === 70 && !left++) ((document.hidden = true), setTimeout(() => (document.hidden = false), 900)); };
  r = await job(blob, { hold: () => (document.hidden ? wait(100) : null) });
  check('the app is left while the job waits for the decoder: nothing is missing', left > 0 && whole(r, 150) && !r.stats.lost, brief(r));
  blob = film(450);
  for (let k = 1; k <= 6; k++) fault.encoderDies.add(72 * k);
  r = await job(blob);
  check('an encoder that is taken away six times in a long film', whole(r, 450) && r.stats.encoderErrors === 6, brief(r));

  blob = film(150);
  /** From 40 % on the camera is needed for so long, counted from the first question. held: what was open at the last one. */
  let held = null;
  const using = (ms) => {
    let on = false, over = false, from = 0;
    held = null;
    return {
      onProgress: (share) => { on = on || share > 0.4; },
      hold() {
        if (!on || over) return null;
        held = String([seen.open, VideoDecoder.open, VideoEncoder.open]);
        over = performance.now() - (from = from || performance.now()) > ms;
        return over ? null : wait(100);
      },
    };
  };
  r = await job(blob, using(1500));
  check('a short wait for the camera costs no new start', whole(r, 150) && seen.contexts === 1 && held === '1,1,1', brief(r) + held);
  blob = film(150);
  r = await job(blob, using(6000));
  check('a long one gives graphics memory and codecs back, and nothing is missing', whole(r, 150) && seen.contexts === 2 && held === '0,0,0', brief(r) + held);
  blob = film(60, { size: [2560, 1440] });
  r = await job(blob, using(1500));
  check('a video above Full HD gives them back at once, so they do not lie beside a photo', whole(r, 60) && seen.contexts === 2 && held === '0,0,0', brief(r) + held);

  /** How far the picture still sways, in pixels: the way of the finished film around its mean over a second. */
  const sway = async (fps) => {
    const move = (t) => 6 * Math.sin(4.4 * t) + 3 * Math.sin(11 * t) + Math.sin(31 * t);
    await job(film(fps * 4, { fps, move }));
    const x = seen.views.map((v, i) => move(i / fps) + v.x), half = fps / 2;
    const rest = x.slice(half, -half).map((v, i) => v - x.slice(i, i + fps + 1).reduce((s, y) => s + y, 0) / (fps + 1));
    return Math.sqrt(rest.reduce((s, y) => s + y * y, 0) / rest.length);
  };
  const [slow, fast] = [await sway(30), await sway(60)];
  check('60 frames per second are steadied as well as 30', fast < 1.3 * slow, say([slow, fast]));
}

if (wanted('row')) {
  console.log('E8 the row in the viewer and the queue, with stand-ins for page, store and job');
  const { page, ui } = await import('./standins.mjs');
  const notes = new Map(), clock = performance.now.bind(performance), timer = setTimeout;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => notes.set(k, v), removeItem: (k) => notes.delete(k) } });
  let ahead = 0, holder = null; // time that passes without waiting for it; the page that has the lock
  performance.now = () => clock() + ahead;
  globalThis.setTimeout = (f, ms) => timer(f, ms / 20); // twenty times as fast
  const locks = (who) => ({ query: async () => ({ held: holder ? [{ name: 'cam.enhance' }] : [] }), request: async (name, o, f) => { if (holder) return f(null); holder = who; await f({ name }); holder = null; } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { userAgent: '', storage: { estimate: async () => ({}) }, locks: locks(1) } });
  const pause = (ms) => new Promise((r) => timer(r, ms / 20));
  const until = async (f) => { for (let i = 0; i < 500 && !f(); i++) await new Promise((r) => timer(r, 20)); };
  const starts = () => JSON.parse(notes.get('cam.enhance') || '[]').map((x) => x.uid + x.starts).join();
  const result = { blob: 'new', first: { width: 9, height: 16 }, stats: { frames: 1, total: 1, crop: 0 } };
  const fresh = () => Object.assign(ui, { video: { uid: 'a', type: 'video', blob: 'old', original: null }, unread: 0, asked: 0, told: [], written: null, thumb: 'thumb', drawing: false });
  let idle = false, begun = 0, end;
  const p = await page(1, () => idle);

  fresh();
  ui.work = ({ hold, onProgress }) => { begun++; for (let i = 1; i <= 100; i++) ((ahead += 500), hold(), onProgress(i / 2000)); return new Promise((r) => (end = () => r(result))); };
  p.view();
  p.row.tap('Enhance');
  await pause(1000);
  check('nothing is set up beside a recording', begun === 0 && p.row.says === 'Paused at 0%|Cancel' && starts() === 'a0', p.row.says + ' ' + starts());
  idle = true;
  await until(() => begun);
  check('it says how long it takes, and once that the app has to stay open', begun === 1 && p.row.says === 'Enhancing 5% \u00b7 16 min left|Cancel' && ui.told.length === 1 && /about 1\d minutes.*open/.test(ui.told[0]), p.row.says + ' ' + ui.told);
  const count = [starts()];
  for (const f of [() => p.hide(true), () => p.hide(false), () => p.leave(), () => p.hide(false)]) (f(), count.push(starts()));
  check('leaving the app does not count as a crash', String(count) === 'a1,a0,a1,a0,a1', String(count));
  await page(2, () => true);
  await pause(4500);
  check('a second tab leaves the job to the first one', begun === 1 && starts() === 'a1', begun + ' ' + starts());

  p.view();
  ui.unread = 5;
  let landed;
  ui.written = new Promise((f) => (landed = f));
  end();
  await until(() => ui.video.original);
  await pause(1000);
  check('until the new file is on the disk the job stays noted, and the row already offers both', starts() === 'a1' && p.row.says === 'Original|Enhanced|Undo', starts() + ' ' + p.row.says);
  landed();
  await until(() => !notes.size);
  check('the disk is busy at the end: the finished video waits for it', ui.video.blob === 'new' && ui.video.original === 'old' && ui.asked === 6 && ui.told.length === 1 && !notes.size, say([ui.video, ui.asked, ui.told, starts()]));
  fresh();
  ui.work = async ({ onProgress }) => { ui.unread = 1e9; for (let i = 1; i <= 10; i++) (onProgress(i / 10), await pause(100)); ui.unread = 0; return result; };
  p.view();
  p.row.tap('Enhance');
  await until(() => !notes.size);
  check('a long recording is written meanwhile: the job goes on', ui.video.blob === 'new', say([ui.video, ui.told]));
  fresh();
  ui.work = async () => ((ui.unread = 1e9), result);
  p.view();
  p.row.tap('Enhance');
  await until(() => ui.asked);
  p.row.tap('Cancel');
  ui.unread = 0;
  await pause(4000);
  check('Cancel while it waits: the old one stays', ui.video.blob === 'old' && p.row.says === 'Enhance' && !ui.told.length, say([ui.video, ui.told]) + p.row.says);
  p.row.tap('Enhance');
  await until(() => ui.told.length);
  check('a disk that never answers: it says so in the end', ui.video.blob === 'old' && ui.asked < 90 && String(ui.told) === 'Enhancing did not work. The video is unchanged.', say([ui.asked, ui.told]));
  fresh();
  ui.work = async () => result;
  ui.written = new Promise((f) => (landed = f));
  p.view();
  p.row.tap('Enhance');
  await until(() => ui.video.original);
  p.row.tap('Undo');
  await until(() => !ui.video.original);
  await pause(200);
  check('Undo while the new file is still being written ends the job too', ui.video.blob === 'old' && p.row.says === 'Enhance' && !notes.size, say([ui.video, starts()]) + p.row.says);
  landed();
  await pause(1000);
  fresh();
  ui.thumb = new Promise((f) => (landed = f));
  p.view();
  p.row.tap('Enhance');
  await until(() => ui.drawing);
  p.row.tap('Cancel');
  landed('thumb');
  await pause(1000);
  check('Cancel at the very end, while the small picture is drawn: the old one stays', ui.video.blob === 'old' && !ui.asked && p.row.says === 'Enhance', say([ui.video, ui.asked]) + p.row.says);
  performance.now = clock;
  globalThis.setTimeout = timer;
}

const browser = wanted('picture') || wanted('app') ? (await startServer(), await launch()) : null;
try {
  if (wanted('picture')) {
    const page = await (await browser.newContext()).newPage();
    page.on('pageerror', (e) => console.log('   pageerror', e.message));
    await page.goto(BASE + '/app/version.json'); // an empty page of the same origin
    /** Runs a function in the page with the test material (shaky.js) as its first argument. */
    const lab = (fn, arg) => page.evaluate(`(async () => (${fn})(await import('/app/test/shaky.js'), ${JSON.stringify(arg ?? null)}))()`);

    console.log('E2 a noisy recording by an unsteady hand');
    const a = await lab(async (T) => T.look((window.walk = await T.record({ n: 75 }))));
    const b = await lab(async (T) => {
      const t0 = performance.now();
      const r = await T.run(window.walk);
      const ms = performance.now() - t0;
      return { ...(await T.look(r.blob)), ms, zoom: r.zoom, beyond: r.beyond, stats: r.stats, first: [r.first.width, r.first.height] };
    });
    console.log('   before ' + say(a) + '\n   after  ' + say(b));
    check('steadier: a third of the shake at most', b.shake < a.shake / 3, say([a.shake, b.shake]));
    check('cleaner: less than 60 % of the noise', b.noise < 0.6 * a.noise, say([a.noise, b.noise]));
    check('fine lines keep their contrast', b.lines > 0.9 * a.lines, say([a.lines, b.lines]));
    check('no border: never beyond the picture, never dark at the rim', b.beyond < 0.01 && b.edge > 80 && b.zoom <= 1 / 0.9 + 1e-6, say([b.beyond, b.edge, b.zoom]));
    check('brightness does not flicker', b.flicker < 1, say([a.flicker, b.flicker]));
    const hue = ([r, g, l]) => (Math.atan2(1.7321 * (g - l), 2 * r - g - l) * 180) / Math.PI;
    check('white stays white', b.white > a.white - 4, say([a.white, b.white]));
    check('colours keep their hue', near(hue(a.rgb), hue(b.rgb), 4), say([a.rgb, b.rgb]));
    check('every picture is there, at its own time', b.pictures === 75 && b.lost === 0 && b.w === a.w && b.h === a.h && near(a.duration, b.duration, 0.001) && b.times.every((x, i) => near(x, a.times[i], 0.0005)), say({ pictures: b.pictures, duration: [a.duration, b.duration] }));
    check('the sound is the same, byte for byte, at the same place', !!a.sound && a.sound.hash === b.sound.hash && a.sound.samples === b.sound.samples && near(a.sound.first, b.sound.first, 1e-4) && near(a.sound.last, b.sound.last, 1e-4), say([a.sound, b.sound]));

    console.log('E3 a tripod shot with something driving past');
    const c = await lab(async (T) => T.look((window.tripod = await T.record({ n: 60, tripod: true })), { tripod: true }));
    const trip = (filter) => lab(async (T, filter) => { const r = await T.run(window.tripod, { tone: false, filter }); return { ...(await T.look(r.blob, { tripod: true })), still: r.still, zoom: r.zoom }; }, filter);
    const d = await trip();
    console.log('   before ' + say(c) + '\n   after  ' + say(d));
    check('it stays exactly where it was', d.still && d.zoom === 1 && d.wander < 0.15, say([d.still, d.zoom, c.wander, d.wander]));
    check('what drives past leaves no trace and stays whole', d.trail < c.trail + 2 && d.inside < c.inside + 2, say({ before: [c.trail, c.inside], after: [d.trail, d.inside] }));
    const all = await trip({ range: [50, 100] });
    check('(the ruler does see ghosts once everything is averaged)', all.trail > c.trail + 8, say([all.trail, all.inside]));

    const fast = await lab(async (T) => {
      const pass = 137, film = await T.record({ n: 16, pass }), r = await T.run(film, { tone: false, steady: false });
      return [(await T.look(film, { pass })).off, (await T.look(r.blob, { pass })).off];
    });
    check('what passes by faster than the search reaches does not smear', fast[0] < 15 && fast[1] < fast[0] + 4, say(fast)); // 28 and more for both: a picture was lost, and the ruler is out of step

    console.log('E4 when the system interferes');
    const gone = await lab(async (T) => {
      T.badEncoders();
      T.fault.dies = (no, picture) => (no === 1 && picture === 25) || (no === 2 && picture === 12);
      const r = await T.run(window.walk);
      T.badEncoders(false);
      return { ...(await T.look(r.blob)), stats: r.stats };
    });
    check('an encoder that is taken away twice: nothing is missing, and it is as steady', gone.stats.encoderErrors === 2 && gone.pictures === 75 && gone.lost === 0 && gone.shake < a.shake / 3 && gone.times.every((x, i) => near(x, a.times[i], 0.0005)), say(gone));
    const lost = await lab(async (T) => {
      const get = HTMLCanvasElement.prototype.getContext, seen = [];
      HTMLCanvasElement.prototype.getContext = function (type, o) { const g = get.call(this, type, o); if (type === 'webgl2') seen.push(g); return g; };
      let once = 0;
      const r = await T.run(window.walk, { onProgress(share) { if (share > 0.4 && !once++) seen[seen.length - 1].getExtension('WEBGL_lose_context').loseContext(); } });
      HTMLCanvasElement.prototype.getContext = get;
      return { ...(await T.look(r.blob)), stats: r.stats };
    });
    check('a graphics context that is lost: the same', lost.stats.graphicsErrors === 1 && lost.pictures === 75 && lost.shake < a.shake / 3 && lost.noise < 0.7 * a.noise, say(lost));
    const stop = await lab(async (T) => {
      const stop = new AbortController();
      let at = 0;
      const e = await T.run(window.walk, { signal: stop.signal, onProgress(share) { if (share > 0.3 && !at) { at = performance.now(); stop.abort(); } } }).then(() => null, (x) => x);
      return { name: e && e.name, ms: performance.now() - at };
    });
    check('Cancel takes effect at once', stop.name === 'AbortError' && stop.ms < 1000, say(stop));
    const text = await lab(async (T) => {
      const ask = (blob, o) => T.examine(blob, o).then(() => 'accepted', (e) => e.code + ': ' + e.message);
      return [await ask(await T.claim(window.walk, 3840, 2160, 6000)), await ask(await T.claim(window.walk, 7680, 4320, 60)), await ask(await T.claim(window.walk, 640, 360, 3)), await ask(new Blob(['not a film'])), await ask(window.walk, { space: 1e5 }), await ask(window.walk)];
    });
    check('what cannot be done is refused before it starts, with the reason', /^refused: .*too long.* 2 minutes/.test(text[0]) && /^refused: .*too large/.test(text[1]) && /^refused: .*too short/.test(text[2]) && /^refused/.test(text[3]) && /^refused: .*storage/.test(text[4]) && text[5] === 'accepted', say(text));
    await page.context().close();
  }

  if (wanted('app')) {
    console.log('E5 the button in the viewer');
    const page = await open(browser, { init: () => { navigator.canShare = () => true; navigator.share = async (d) => { window.__shared = d.files[0].size; }; } });
    watch(page);
    const put = (o) => page.evaluate(async (o) => {
      const T = await import('/app/test/shaky.js');
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
      const thumb = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
      return window.__cam.store.add({ type: 'video', mode: 'video', blob: await T.record(o), thumb, created: Date.now(), w: T.W, h: T.H, duration: o.n / T.FPS }).uid;
    }, o);
    const state = (uid) => page.evaluate(async (uid) => {
      const T = await import('/app/test/shaky.js'), r = await window.__cam.store.get(uid);
      return { hash: await T.hash(r.blob), size: r.blob.size, thumb: r.thumb.size, original: r.original ? await T.hash(r.original) : null, note: localStorage.getItem('cam.enhance') };
    }, uid);
    /** Noise in the grey field of the video on show. */
    const grain = () => page.evaluate(async () => {
      const v = document.querySelector('#viewstage video');
      for (let i = 0; i < 100 && (v.readyState < 2 || v.currentTime < 0.4); i++) await new Promise((r) => setTimeout(r, 50));
      const g = Object.assign(document.createElement('canvas'), { width: 640, height: 360 }).getContext('2d');
      g.drawImage(v, 0, 0, 640, 360);
      const d = g.getImageData(197, 55, 40, 28).data, l = [];
      for (let i = 0; i < d.length; i += 4) l.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
      const m = l.reduce((s, x) => s + x, 0) / l.length;
      return Math.sqrt(l.reduce((s, x) => s + (x - m) ** 2, 0) / l.length);
    });
    const row = page.locator('.enhance');
    const press = (name) => row.getByRole('button', { name, exact: true }).tap();
    const says = (re, ms = 60000) => page.waitForFunction((s) => { const r = document.querySelector('.enhance'); return r && !r.hidden && new RegExp(s).test(r.textContent); }, re.source, { timeout: ms }).then(() => true, () => false);
    const view = async () => { if (await page.locator('#gallery').isHidden()) await page.locator('#gal').tap(); await page.locator('.tile').first().tap(); await page.waitForTimeout(300); };

    /** Nobody has touched the phone for two minutes. How many locks keep the screen on now? The first call only gets rid of Chrome's own. */
    const lit = () => page.evaluate(async () => {
      window.__cam.use.touched = performance.now() - 125000;
      window.__cam.checkUse();
      await new Promise((r) => setTimeout(r, 100));
      if (window.__lit === undefined) {
        window.__lit = 0;
        const request = async () => { const l = { released: false, release: async () => { l.released = true; window.__lit--; } }; window.__lit++; return l; };
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
      }
      return window.__lit;
    });
    await lit();

    const uid = await put({ n: 75 });
    await waitIdle(page);
    const was = await state(uid);
    await view();
    check('a video has the button "Enhance"', (await row.isVisible()) && (await row.innerText()).trim() === 'Enhance', await row.innerText().catch((e) => e.message));
    const rough = await grain();
    await press('Enhance');
    check('it says how far it is and offers Cancel', await says(/^Enhancing (\d|[1-9]\d)%Cancel$/), await row.innerText());
    await press('Cancel');
    await page.waitForTimeout(1200);
    let now = await state(uid);
    check('Cancel: the video is as it was', (await row.innerText()).trim() === 'Enhance' && now.hash === was.hash && !now.original && !now.note, say(now));

    await press('Enhance');
    await says(/Enhancing [1-9]/);
    const during = await lit();
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
    await page.waitForTimeout(600);
    const held = await row.innerText();
    await page.waitForTimeout(1200);
    check('it rests while the app is not in front, and says so', (await row.innerText()) === held && /^Paused at \d+%/.test(held), held + ' ' + (await row.innerText()));
    await page.evaluate(() => { delete document.hidden; });
    check('and goes on: the enhanced video takes the place of the old one', await says(/Undo/), await row.innerText());
    await waitIdle(page);
    const later = await lit();
    check('the screen stays on as long as it works, without a touch', during === 1 && later === 0, during + ', afterwards ' + later);
    now = await state(uid);
    check('the recording is kept beside it', now.original === was.hash && now.hash !== was.hash && !now.note && now.thumb !== was.thumb, say([was, now]));
    const fine = await grain();
    check('the viewer shows the cleaner one', fine < 0.7 * rough, say([rough, fine]));
    await page.screenshot({ path: 'enhanced.png' });
    await press('Original');
    check('Original shows the recording for comparison', near(await grain(), rough, 0.25 * rough), say([rough, await grain()]));
    await page.locator('#viewsave').tap();
    await page.waitForFunction(() => window.__shared, null, { timeout: 5000 }).catch(() => {});
    check('Save takes the one on show', (await page.evaluate(() => window.__shared)) === was.size, say([await page.evaluate(() => window.__shared), was.size, now.size]));
    await page.locator('#dialogno').tap();
    await press('Enhanced');
    check('and back to the enhanced one', (await grain()) < 0.7 * rough && (await state(uid)).hash === now.hash);
    await press('Undo');
    await page.locator('#dialogyes').tap();
    await says(/^Enhance$/, 5000);
    await waitIdle(page);
    now = await state(uid);
    check('Undo puts the recording back', now.hash === was.hash && !now.original && (await row.innerText()).trim() === 'Enhance', say(now));

    console.log('E6 failure, and the page going away');
    await page.evaluate(async () => { const T = await import('/app/test/shaky.js'); T.badEncoders(); T.fault.dies = () => true; });
    await press('Enhance');
    const told = await page.waitForFunction(() => { const t = document.getElementById('toast'); return !t.hidden && t.textContent; }, null, { timeout: 40000 }).then((h) => h.jsonValue(), () => '');
    now = await state(uid);
    check('no encoder: a short message, and the video is untouched', told === 'Enhancing did not work. The video is unchanged.' && now.hash === was.hash && !now.original && !now.note && (await says(/^Enhance$/, 3000)), say([told, now]));
    await page.evaluate(async () => (await import('/app/test/shaky.js')).badEncoders(false));
    await press('Enhance');
    await says(/Enhancing [1-9]/);
    now = await state(uid);
    const noted = !!now.note;
    await page.reload();
    await ready(page);
    now = await state(uid);
    check('the page goes away in the middle: the video is untouched, and what was to be done is noted', noted && now.hash === was.hash && !now.original && !!now.note, say(now));
    await view();
    check('it starts again by itself', await says(/Undo/), await row.innerText());
    await waitIdle(page);
    now = await state(uid);
    check('and gets done', now.original === was.hash && !now.note, say(now));
    await page.locator('#viewback').tap();
    await page.evaluate(async () => {
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
      window.__cam.store.add({ type: 'image', mode: 'photo', blob, thumb: blob, created: Date.now() + 5000, w: 64, h: 48 });
    });
    await page.waitForTimeout(500);
    await page.locator('.tile').first().tap();
    await page.waitForTimeout(300);
    check('a photo has no such button', (await page.locator('#viewer').isVisible()) && (await row.isHidden()));
    const errors = page.errors.filter((e) => !/taken away|CONTEXT_LOST_WEBGL: loseContext/.test(e)); // the job gives its graphics memory back that way
    check('no errors in the console', !errors.length, errors.slice(0, 4).join(' | '));
  }
} catch (e) {
  check('t13 ran to the end', false, e.stack);
} finally {
  if (browser) (await browser.close(), stopServer());
}
const { passes, failures } = summary();
console.log(`t13: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
