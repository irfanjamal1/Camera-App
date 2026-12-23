// Group 21: Portrait photos of anything. What stays sharp (a tap, the people, the main thing), where a tap lands in
// the photo, the look of the blur, the live preview, and what happens when the engine is missing or dies.
//   node test/t21.mjs [plain] [tap] [rest] [big]    only these parts
import fs from 'node:fs';
import { startServer, stopServer, launch, open, waitCount, waitIdle, records, clearStore, samples, setMode, shutter, ctl, check, summary, dump, patchStats, REPO } from './h.mjs';
import { findSubject, spreadPoints, dropIslands, resembles } from '../src/subject/mask.js';
import { unpackModel, readGraph } from '../src/subject/model.js';

const parts = process.argv.slice(2);
const wants = (part) => !parts.length || parts.includes(part);

// ------------------------------------------------------------------------------------------------ plain functions

const S = 128;
/** An outline (or a person mask) with discs in it: [x, y, r] in 0..1. */
const discs = (...list) => Uint8Array.from({ length: S * S }, (_, i) => (list.some(([x, y, r]) => Math.hypot(((i % S) + 0.5) / S - x, (Math.floor(i / S) + 0.5) / S - y) < r) ? 255 : 0));
const area = (m) => m.reduce((n, v) => n + (v > 127), 0) / m.length;
const has = (m, x, y) => m[Math.floor(y * S) * S + Math.floor(x * S)] > 127;
/** A network that outlines the disc under each point. */
const network = (things) => {
  const asked = [];
  const ask = async (points) => (asked.push(points), discs(...things.filter(([x, y, r]) => points.some(([u, v]) => Math.hypot(u - x, v - y) < r))));
  return { ask, asked };
};
const person = (...list) => ({ mask: discs(...list), w: S, h: S });
if (wants('plain')) {
  console.log('T210 choosing the subject');
  let looked = 0; // how often the person model was asked
  const find = ({ people, ...o }) => findSubject({ ...o, people: async () => (looked++, people) });
  const cup = [0.2, 0.7, 0.1];
  const man = [0.7, 0.4, 0.2];
  const n = network([cup, man]);
  let r = await find({ ask: n.ask, size: S, tap: [0.21, 0.72], people: person(man) });
  check('a tap decides, even with a person in the picture', r.kind === 'tap' && has(r.mask, 0.2, 0.7) && !has(r.mask, 0.7, 0.4) && looked === 0, r.kind + ' ' + looked);
  r = await find({ ask: network([[0.5, 0.5, 0.2], man]).ask, size: S, tap: [0.1, 0.1], people: person(man) });
  check('a tap that finds nothing leaves it to the people, not to the thing in the middle', r.kind === 'people' && has(r.mask, 0.7, 0.4), r.kind);
  r = await find({ ask: n.ask, size: S, tap: null, people: person(man) });
  check('without a tap the person stays sharp', r.kind === 'people' && has(r.mask, 0.7, 0.4) && !has(r.mask, 0.2, 0.7), r.kind);

  // The network answers for one point at most, so the second person needs a second question.
  const pair = [[0.25, 0.5, 0.15], [0.75, 0.5, 0.15]];
  const shy = network(pair);
  let calls = 0;
  r = await find({ ask: (p) => shy.ask(calls++ ? p : p.slice(0, 1)), size: S, tap: null, people: person(...pair) });
  check('someone the network left out is asked for again', r.kind === 'people' && calls === 2 && has(r.mask, 0.25, 0.5) && has(r.mask, 0.75, 0.5), JSON.stringify([r.kind, calls]));
  r = await find({ ask: async () => discs([0.7, 0.4, 0.05]), size: S, tap: null, people: person(man) });
  check('an outline that loses the person is not used', r.kind === 'person model' && r.coarse && area(r.mask) > 0.1, r.kind);
  r = await find({ ask: async () => discs([0.5, 0.5, 0.68]), size: S, tap: null, people: person([0.5, 0.5, 0.15]) });
  check('an outline that takes in half the room is not used', r.kind === 'person model', r.kind);
  r = await find({ ask: null, size: S, tap: [0.2, 0.7], people: person(man) });
  check('without the network people still work', r.kind === 'person model', r.kind);

  const middle = network([[0.5, 0.52, 0.2]]);
  r = await find({ ask: middle.ask, size: S, tap: null, people: person([0.5, 0.5, 0.05]) });
  check('nobody there: the main thing in the middle', r.kind === 'thing' && has(r.mask, 0.5, 0.5), r.kind);
  // A cake that the person model takes for somebody, half-heartedly: the network sees no such person.
  const vague = person([0.45, 0.45, 0.42]);
  vague.mask = vague.mask.map((v) => (v ? 170 : 0));
  r = await find({ ask: middle.ask, size: S, tap: null, people: vague });
  check('a vague person that the network does not see gives way to the main thing', r.kind === 'thing' && !has(r.mask, 0.15, 0.45), r.kind);
  r = await find({ ask: async () => new Uint8Array(S * S), size: S, tap: null, people: vague });
  check('and stays where there is no such thing', r.kind === 'person model' && has(r.mask, 0.15, 0.45), r.kind);
  const all = (inside) => async () => Uint8Array.from({ length: S * S }, (_, i) => (inside((i % S) / S, Math.floor(i / S) / S) ? 255 : 0));
  r = await find({ ask: all((x, y) => Math.min(x, y, 1 - x, 1 - y) > 0.05), size: S, tap: null, people: null });
  check('nearly the whole picture is not a subject', r.kind === 'none' && !r.mask, r.kind);
  r = await find({ ask: all((x) => x < 0.65), size: S, tap: null, people: null });
  check('what runs along most of the border is not a subject', r.kind === 'none' && !r.mask, r.kind);
  const fading = (k) => async () => Uint8Array.from({ length: S * S }, (_, i) => Math.max(0, Math.min(255, 128 + (0.25 - Math.hypot((i % S) / S - 0.5, Math.floor(i / S) / S - 0.5)) * k)));
  const crisp = await find({ ask: fading(9000), size: S, tap: null, people: null });
  r = await find({ ask: fading(900), size: S, tap: null, people: null });
  check('an outline that fades out is a guess, not a thing', crisp.kind === 'thing' && r.kind === 'none', crisp.kind + ' ' + r.kind);
  // The finished picture against the photo: soft is fine, black or something else is not.
  const grid = (f) => Array.from({ length: 256 }, (_, i) => f(i % 16, i >> 4));
  const photo = grid((x, y) => 60 + 6 * x + (y > 8 ? 50 : 0));
  const dim = grid((x, y) => 4 + (x > 11 && y < 4 ? 40 : 0));
  const same = [resembles(grid((x, y) => 66 + 5 * x + 6 * y), photo), resembles(photo, photo), resembles(grid(() => 118), grid(() => 120))];
  const not = [resembles(grid(() => 0), photo), resembles(grid(() => 0), dim), resembles(grid(() => 0), grid(() => 120)), resembles(grid((x, y) => photo[(15 - y) * 16 + 15 - x]), photo)];
  check('a finished picture that is black or shows something else is noticed', same.every(Boolean) && !not.some(Boolean), JSON.stringify([same, not]));
  r = await find({ ask: async () => new Uint8Array(S * S), size: S, tap: [0.5, 0.5], people: null });
  check('an empty outline is not a subject', r.kind === 'none', r.kind);

  const three = spreadPoints(discs([0.2, 0.5, 0.12], [0.5, 0.5, 0.14], [0.8, 0.5, 0.12]), S, S, 153);
  check('everyone in a group gets a point', three && three.points.length >= 3 && [0.2, 0.5, 0.8].every((x) => three.points.some(([u]) => Math.abs(u - x) < 0.1)), JSON.stringify(three));
  const m = dropIslands(discs([0.3, 0.5, 0.2], [0.85, 0.2, 0.02]), S, [[0.3, 0.5]]);
  check('loose specks go, the chosen piece stays', has(m, 0.3, 0.5) && !has(m, 0.85, 0.2));

  const packed = new Uint8Array(fs.readFileSync(REPO + '/vendor/models/subject.bin'));
  const g = readGraph(unpackModel(packed));
  check('the network file opens', g.ops.length > 100 && g.tensors[g.input].shape.join() === '1,512,512,4', g.ops.length + ' ' + g.tensors[g.input].shape);
  let refused = 0;
  for (const bad of [packed.slice(0, packed.length - 5), Uint8Array.from(packed.slice(0, 64), (v) => v ^ 1)]) {
    try {
      unpackModel(bad);
    } catch {
      refused++;
    }
  }
  check('a damaged network file is refused', refused === 2, String(refused));
}

// ------------------------------------------------------------------------------------------------ in the app

const finish = () => {
  const r = summary();
  console.log(`\n${r.passes} passed, ${r.failures} failed`);
  process.exit(r.failures ? 1 : 0);
};
if (!['tap', 'rest', 'big'].some(wants)) finish();
await startServer();
const browser = await launch();

const LEFT = [0.34, 0.33]; // two balls on a busy floor, places in the camera's whole picture
const RIGHT = [0.66, 0.68];
const BACK = [0.02, 0.03, 0.22, 0.2]; // of the astronaut's picture, see t3
const FACE = [0.38, 0.14, 0.22, 0.2];

/** Show two patterned balls (or none) on a patterned background. */
const scene = (page, balls = true, radius = 125) =>
  page.evaluate(
    async ([balls, LEFT, RIGHT, radius]) => {
      const c = new OffscreenCanvas(960, 1280);
      const x = c.getContext('2d');
      let seed = 7;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      x.fillStyle = '#7d8a93';
      x.fillRect(0, 0, 960, 1280);
      for (let i = 0; i < 9000; i++) {
        const v = 105 + rnd() * 60;
        x.fillStyle = `rgb(${v},${v + 10},${v + 16})`;
        x.fillRect(rnd() * 960, rnd() * 1280, 6, 6);
      }
      const ball = ([u, v], colour, dark) => {
        const [cx, cy, r] = [u * 960, v * 1280, radius];
        x.save();
        x.beginPath();
        x.arc(cx, cy, r, 0, 7);
        x.clip();
        x.fillStyle = colour;
        x.fillRect(cx - r, cy - r, 2 * r, 2 * r);
        x.fillStyle = dark;
        for (let k = -r; k < r; k += 14) x.fillRect(cx - r, cy + k, 2 * r, 5);
        x.restore();
      };
      if (balls) {
        ball(LEFT, '#d8402c', '#9c2a1c');
        ball(RIGHT, '#e8c02c', '#a8841c');
      }
      window.__mock.image = await createImageBitmap(c);
      await new Promise((r) => setTimeout(r, 400));
    },
    [balls, LEFT, RIGHT, radius]
  );

/** Tap the viewfinder at a place in 0..1 of what it shows. */
async function tapAt(page, [x, y]) {
  const b = await page.locator('#finder').boundingBox();
  await page.locator('#finder').tap({ position: { x: x * b.width, y: y * b.height } });
}
/** Middle of the ring in 0..1 of the viewfinder, or null. */
const ring = (page) =>
  page.evaluate(() => {
    const n = document.querySelector('.subjring');
    if (!n || n.hidden) return null;
    const r = n.getBoundingClientRect();
    const f = document.getElementById('finder').getBoundingClientRect();
    return [(r.left + r.width / 2 - f.left) / f.width, (r.top + r.height / 2 - f.top) / f.height];
  });
const near = (a, b, d = 0.02) => !!a && Math.hypot(a[0] - b[0], a[1] - b[1]) < d;
/** Sharpness around a place in the stored photo. */
const sharp = async (page, id, [x, y], d = 0.05) => (await patchStats(page, id, [x - d, y - d * 0.75, 2 * d, 1.5 * d])).sharp;

/** Take a portrait and return its record and what the engine reported about it (log: why there may be nothing). */
async function portrait(page, ms = 40000) {
  const before = await page.evaluate(() => window.__cam.store.count());
  page.lines.length = 0;
  await shutter(page);
  await waitCount(page, before + 1, ms);
  await waitIdle(page, ms);
  const line = page.lines.filter((l) => l.includes('perf portrait')).pop() || ''; // the plain photo may have been stored first
  const log = page.lines.filter((l) => /portrait|engine/.test(l) && !l.includes('perf')).join(' | ');
  return { ...(await records(page))[0], line, log, subject: (line.match(/subject=(.+?) percent=/) || [])[1] || '' };
}
const listen = (page) => {
  page.lines = [];
  page.on('console', (m) => page.lines.push(m.text()));
};
/** Fine detail around places in the live picture, at a third of its size: there the grain against bands does not count. */
const live = (page, places) =>
  page.evaluate((places) => {
    const c = window.__cam.live.view.snapshot();
    return places.map(([x, y]) => {
      const w = Math.round((0.1 * c.width) / 3), h = Math.round((0.075 * c.height) / 3);
      const s = document.createElement('canvas');
      s.width = w; s.height = h;
      const x3 = s.getContext('2d', { willReadFrequently: true });
      x3.imageSmoothingQuality = 'high';
      x3.drawImage(c, (x - 0.05) * c.width, (y - 0.0375) * c.height, 0.1 * c.width, 0.075 * c.height, 0, 0, w, h);
      const d = x3.getImageData(0, 0, w, h).data;
      const g = (x, y) => { const i = (y * w + x) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; };
      let sum = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) sum += Math.abs(4 * g(x, y) - g(x - 1, y) - g(x + 1, y) - g(x, y - 1) - g(x, y + 1));
      return sum / ((w - 2) * (h - 2));
    });
  }, places);
/** Wait until the live picture keeps `there` sharp and `other` soft. @returns {Promise<string>} '' or what it shows instead */
async function follows(page, there, other, ms = 8000) {
  let v = [];
  for (const until = Date.now() + ms; Date.now() < until; await page.waitForTimeout(150)) {
    v = await live(page, [there, other]).catch(() => [0, 0]);
    if (v[0] > 3 && v[1] < v[0] * 0.35) return '';
  }
  return v.map((n) => n.toFixed(1)).join(' / ');
}
/** Portrait mode, with its engine ready. */
async function toPortrait(page) {
  await setMode(page, 'portrait');
  await page.waitForFunction(() => window.__cam.portraits.loading, null, { timeout: 15000 });
  return page.evaluate(() => window.__cam.portraits.load());
}

async function tapping() {
  const page = await open(browser);
  listen(page);

  console.log('T211 a tap chooses the subject');
  await scene(page);
  check('the portrait engine starts in its worker', await toPortrait(page));
  check('no ring before a tap', (await ring(page)) === null);
  await ctl(page, 'depth').tap();
  await tapAt(page, [0.2, 0.2]);
  check('a tap that closes a tray chooses nothing', (await page.locator('#tray').isHidden()) && (await ring(page)) === null);
  await tapAt(page, LEFT);
  check('the ring is where the tap was', near(await ring(page), LEFT), JSON.stringify(await ring(page)));
  let wrong = await follows(page, LEFT, RIGHT);
  check('the live picture keeps the tapped thing sharp and blurs the other', !wrong, wrong);
  await page.screenshot({ path: 'shot-subject-ring.png' });
  let p = await portrait(page);
  await dump(page, p.id, 'out-subject-left.jpg');
  let [l, r, b] = [await sharp(page, p.id, LEFT), await sharp(page, p.id, RIGHT), await sharp(page, p.id, [0.75, 0.25])];
  console.log('   tapped left: sharpness left', l.toFixed(1), 'right', r.toFixed(1), 'floor', b.toFixed(1), '|', p.line);
  check('the tapped thing decides', p.subject === 'tap', p.line);
  check('it stays sharp, everything else is blurred', l > 4 && r < l * 0.25 && b < l * 0.25, [l, r, b].join(' '));
  check('full size, with a thumbnail', p.w === 960 && p.h === 1280 && p.thumb > 1000, JSON.stringify(p));
  const scene2 = await page.evaluate(async (id) => {
    const a = new Uint8Array(await (await window.__cam.store.get(id)).blob.slice(0, 4096).arrayBuffer());
    const want = [0xa4, 0x06, 0, 3, 0, 0, 0, 1, 0, 2]; // SceneCaptureType = portrait
    return a.some((_, i) => want.every((v, k) => a[i + k] === v));
  }, p.id);
  check('the file says that it is a portrait', scene2);

  await tapAt(page, RIGHT);
  check('a second tap moves the ring', near(await ring(page), RIGHT), JSON.stringify(await ring(page)));
  p = await portrait(page);
  [l, r] = [await sharp(page, p.id, LEFT), await sharp(page, p.id, RIGHT)];
  check('and the subject with it', r > 4 && l < r * 0.25, [l, r].join(' '));
  wrong = await follows(page, RIGHT, LEFT);
  check('in the live picture as well', !wrong, wrong);
  const right = await ring(page);
  await tapAt(page, right);
  check('a tap on the ring removes it', (await ring(page)) === null && (await page.evaluate(() => window.__cam.subjectTap.at())) === null);
  await page.waitForFunction(() => /Tap what should stay sharp/.test(document.getElementById('hint').textContent), null, { timeout: 8000 }).catch(() => {});
  const all = await live(page, [LEFT, RIGHT]);
  check('then the live picture looks for people again, and says what to do', all[0] > 3 && all[1] > 3 && /Tap what should stay sharp/.test(await page.locator('#hint').textContent()), JSON.stringify([all, await page.locator('#hint').textContent()]));

  console.log('T212 the point follows shape, zoom and mirror');
  const outer = { w: 0.75, h: 0.75 }; // what 9:16 and 1:1 leave of a 3:4 frame
  const shapes = [
    ['16:9', ([x, y]) => [0.5 + (x - 0.5) / outer.w, y]],
    ['1:1', ([x, y]) => [x, 0.5 + (y - 0.5) / outer.h]],
  ];
  await tapAt(page, LEFT);
  for (const [name, place] of shapes) {
    await ctl(page, 'aspect').tap();
    await page.waitForTimeout(250);
    check(name + ': the ring stays on the thing', near(await ring(page), place(LEFT)), JSON.stringify([await ring(page), place(LEFT)]));
    p = await portrait(page);
    [l, r] = [await sharp(page, p.id, place(LEFT)), await sharp(page, p.id, place(RIGHT), 0.03)];
    check(name + ': and so does the photo', l > 4 && r < l * 0.25, [l, r, p.w, p.h].join(' '));
  }
  await ctl(page, 'aspect').tap();
  await page.evaluate(() => { window.__cam.camera.setZoom(1.4); });
  await page.locator('.zchip', { hasText: '2' }).first().tap(); // x2: both balls leave the middle
  await page.waitForTimeout(300);
  const twice = ([x, y]) => [0.5 + (x - 0.5) * 2, 0.5 + (y - 0.5) * 2];
  check('zoomed in: the ring stays on the thing', near(await ring(page), twice(LEFT), 0.03), JSON.stringify([await ring(page), twice(LEFT)]));
  await page.locator('.zchip', { hasText: '1' }).first().tap();
  await page.waitForTimeout(300);
  check('and back', near(await ring(page), LEFT), JSON.stringify(await ring(page)));

  console.log('T213 forgotten with the mode and the camera');
  await setMode(page, 'photo');
  check('another mode takes the ring away', (await ring(page)) === null);
  await page.waitForFunction(() => !window.__cam.portraits.worker, null, { timeout: 8000 }).catch(() => {});
  check('and gives the memory back', await page.evaluate(() => !window.__cam.portraits.worker && !window.__cam.portraits.loading));
  await toPortrait(page);
  check('back in Portrait nothing is chosen', (await ring(page)) === null);
  await tapAt(page, LEFT);
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.live && window.__cam.camera.front, null, { timeout: 15000 });
  await page.waitForTimeout(600);
  check('the other camera takes it away too', (await ring(page)) === null, JSON.stringify(await ring(page)));

  console.log('T214 front camera: the preview is mirrored, the photo only if asked for');
  const flipped = ([x, y]) => [1 - x, y];
  await tapAt(page, flipped(LEFT));
  const mirrored = await follows(page, LEFT, RIGHT);
  check('the live picture follows the tap there too', !mirrored, mirrored);
  p = await portrait(page);
  let at = (await page.evaluate(() => window.__cam.state.mirrorFront)) ? [flipped(LEFT), flipped(RIGHT)] : [LEFT, RIGHT];
  [l, r] = [await sharp(page, p.id, at[0]), await sharp(page, p.id, at[1])];
  check('mirrored photo: the tapped thing is sharp', l > 4 && r < l * 0.25 && p.subject === 'tap', [l, r, p.subject].join(' '));
  await page.evaluate(() => window.__cam.app.set('mirrorFront', !window.__cam.state.mirrorFront));
  p = await portrait(page);
  at = at.map(flipped);
  [l, r] = [await sharp(page, p.id, at[0]), await sharp(page, p.id, at[1])];
  check('photo as seen by others: the same thing is sharp', l > 4 && r < l * 0.25 && p.subject === 'tap', [l, r, p.subject].join(' '));
  await page.evaluate(() => window.__cam.app.set('mirrorFront', !window.__cam.state.mirrorFront));
  await page.locator('#flip').tap();
  await page.waitForFunction(() => window.__cam.camera.live && !window.__cam.camera.front, null, { timeout: 15000 });
  await page.waitForTimeout(600);

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await page.context().close();
}

async function therest() {
  const page = await open(browser, {
    init: () => {
      // The largest size every canvas of the page has had.
      window.__canvases = [];
      const make = document.createElement.bind(document);
      document.createElement = (name, ...rest) => {
        const n = make(name, ...rest);
        if (String(name).toLowerCase() === 'canvas') window.__canvases.push(n);
        return n;
      };
      for (const side of ['width', 'height']) {
        const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side);
        Object.defineProperty(HTMLCanvasElement.prototype, side, {
          ...d,
          set(v) {
            d.set.call(this, v);
            this.__peak = Math.max(this.__peak || 0, this.width * this.height);
          },
        });
      }
    },
  });
  listen(page);

  console.log('T215 no tap');
  let p;
  await toPortrait(page);
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/coffee.png'); });
  await page.waitForTimeout(500);
  p = await portrait(page);
  await dump(page, p.id, 'out-subject-coffee.jpg');
  check('a thing in the middle is found without a tap', p.subject === 'thing', p.line);
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.__canvases.length = 0; });
  p = await portrait(page);
  await dump(page, p.id, 'out-subject-astronaut.jpg');
  check('a person is found first', p.subject === 'people', p.line);
  const big = await page.evaluate(() => window.__canvases.filter((c) => c.__peak >= 960 * 1280).length);
  check('one full-size canvas on the page, not two', big === 1, String(big));
  await scene(page, false);
  p = await portrait(page);
  const toast = await page.locator('#toast').textContent();
  const still = await patchStats(page, p.id, [0.1, 0.1, 0.2, 0.2]);
  // This floor measures 4.7 as the camera gives it and 0.4 to 0.5 once it is blurred.
  check('nothing to keep sharp: no blur, and the app says so', p.subject === 'none' && /Saved without blur/.test(toast) && still.sharp > 2, JSON.stringify([p.line, p.log, toast, still.sharp]));

  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /tflite/.test(n)));
  check('people were found without a copy of the person model on the page', loaded.length === 0, loaded.join(' '));

  console.log('T216 a small thing in the live preview, and what it costs');
  await scene(page, true, 70);
  const run = () =>
    page.evaluate(async () => {
      const { view } = window.__cam.live;
      const [f, m, x, t] = [view.frames, view.masks, view.missed, performance.now()];
      await new Promise((r) => setTimeout(r, 2500));
      const s = (performance.now() - t) / 1000;
      return { active: view.active, share: view.engine.settle.coverage, fps: (view.frames - f) / s, outlines: (view.masks - m) / s, delay: view.delay, page: view.cost, missed: (view.missed - x) / s };
    });
  const people = await run(); // as it is without a tap: the person model, and nobody there
  await tapAt(page, LEFT);
  await page.waitForFunction(() => window.__cam.live && window.__cam.live.view.active && window.__cam.live.view.masks > 12, null, { timeout: 15000 }).catch(() => {});
  const cost = await run();
  console.log('   looking for people, live:', JSON.stringify(people));
  // What one outline takes in either worker while the live picture runs.
  const each = await page.evaluate(async (at) => {
    const { portraits } = window.__cam;
    const source = portraits.maskSource(() => at);
    const out = {};
    for (const [name, run] of [['person', portraits.people], ['outline', source.run]]) {
      const ms = [];
      for (let i = 0; i < 9; i++) {
        const px = new Uint8Array(256 * 256 * 4).map((_, k) => (k * 7919) & 255);
        const t = performance.now();
        await run(px, 256, 256);
        ms.push(performance.now() - t);
      }
      out[name] = ms.sort((a, b) => a - b)[4];
    }
    return out;
  }, LEFT);
  console.log('   tapped thing, live:', JSON.stringify(cost), 'median ms:', JSON.stringify(each));
  check('a tapped thing of less than three percent of the picture counts', cost.active && cost.share > 0.001 && cost.share < 0.03, JSON.stringify(cost));
  // The page's thread is not what limits it: the outline is found in the worker.
  check('the picture runs on meanwhile', cost.fps > 8 && cost.page < 15, JSON.stringify(cost));

  await tapAt(page, await ring(page));

  console.log('T220 one after the other: the live blur rests while a portrait is made');
  await page.waitForFunction(() => window.__cam.live && !document.getElementById('fx').hidden, null, { timeout: 15000 });
  await page.evaluate(() => {
    const { portraits } = window.__cam;
    const { photo } = portraits;
    portraits.photo = async (...a) => {
      await new Promise((r) => setTimeout(r, 600));
      const { engine } = window.__cam.live.view;
      window.__rest = { hidden: document.getElementById('fx').hidden, frame: !!engine.g.input, spare: engine.g.pool.size, merging: window.__cam.engine.jobs.size };
      return photo.apply(portraits, a);
    };
    window.__undo = () => { portraits.photo = photo; };
  });
  await portrait(page);
  const rest = await page.evaluate(() => (window.__undo(), window.__rest));
  check('it has given back the camera frame, and the plain live picture is on the screen', rest.hidden && !rest.frame && !rest.spare && !rest.merging, JSON.stringify(rest));
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 8000 }).catch(() => {});
  check('and goes on afterwards', await page.evaluate(() => !document.getElementById('fx').hidden && !!window.__cam.live.view.engine.g.input));

  console.log('T217 the engine dies');
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await page.waitForTimeout(500);
  const alive = await portrait(page);
  const dying = () => {
    const ask = window.__cam.portraits._ask;
    window.__cam.portraits._ask = function (message, ...a) {
      const answer = ask.call(this, message, ...a);
      if (message.t !== 'photo') return answer;
      this._fail('stopped by the test');
      window.__cam.portraits._ask = ask;
      return answer;
    };
  };
  await page.evaluate(dying);
  p = await portrait(page);
  const [ab, af, db, df] = [await patchStats(page, alive.id, BACK), await patchStats(page, alive.id, FACE), await patchStats(page, p.id, BACK), await patchStats(page, p.id, FACE)];
  console.log('   background and face: portrait worker', ab.sharp.toFixed(2), af.sharp.toFixed(2), '| older effect', db.sharp.toFixed(2), df.sharp.toFixed(2));
  check('the photo is there all the same, blurred by the older effect', !p.subject && p.w === 960 && db.sharp < df.sharp * 0.3 && ab.sharp < af.sharp * 0.3, JSON.stringify([p.line, db.sharp, df.sharp, ab.sharp, af.sharp]));
  p = await portrait(page);
  check('and the next one has a new engine', p.subject === 'people', p.line);
  // On a slow phone: the photo gets on, but all in all it takes longer than the page waits without a sign of life.
  await page.evaluate(() => {
    const { portraits } = window.__cam;
    const { worker } = portraits;
    const real = worker.onmessage;
    portraits.patience = 3;
    window.__signs = 0;
    worker.onmessage = async (e) => {
      if (e.data.t === 'alive') window.__signs++;
      for (let i = 0; e.data.t === 'done' && i < 6; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        real({ data: { t: 'alive' } });
      }
      real(e);
    };
  });
  p = await portrait(page);
  const signs = await page.evaluate(() => { window.__cam.portraits.patience = 15; return window.__signs; });
  check('slow is not taken for hanging', p.subject === 'people' && signs >= 3, JSON.stringify([signs, p.line, p.log]));
  // iOS takes the graphics context away in the middle of a portrait.
  const losing = () => {
    const { portraits, engine } = window.__cam;
    const ask = portraits._ask;
    portraits._ask = function (message, ...a) {
      const answer = ask.call(this, message, ...a);
      if (message.t !== 'photo') return answer;
      portraits._ask = ask;
      this._message({ t: 'failed', id: this.next - 1, why: 'graphics context lost', fatal: true });
      return answer;
    };
    window.__merges = 0;
    const { shoot } = engine;
    engine.shoot = function (...a) { window.__merges++; return shoot.apply(this, a); };
  };
  await page.evaluate(losing);
  p = await portrait(page);
  const struck = await page.evaluate(() => [window.__cam.portraits.strikes, window.__cam.portraits.proven, JSON.parse(localStorage.getItem('cam.subject.v1')).strikes]);
  check('context lost during a portrait: the photo is there, and it is remembered', p.w === 960 && JSON.stringify(struck) === '[1,false,1]', JSON.stringify([struck, p.line]));
  await page.evaluate(() => { window.__merges = 0; });
  p = await portrait(page);
  check('the next one: stored plain first, and the portrait worker has the graphics to itself', p.subject === 'people' && page.lines.some((l) => /perf portrait.*first=plain/.test(l)) && (await page.evaluate(() => window.__merges)) === 0, JSON.stringify([p.line, p.log]));
  await page.evaluate(() => { const { portraits } = window.__cam; portraits.strikes = 0; portraits.proven = true; });
  // The older effect knows people only: it must not blur just what the user has tapped.
  await tapAt(page, [BACK[0] + BACK[2] / 2, BACK[1] + BACK[3] / 2]);
  await page.evaluate(dying);
  p = await portrait(page);
  const kept = await patchStats(page, p.id, BACK);
  check('a tapped thing is not blurred by the older effect', !p.subject && kept.sharp > db.sharp * 2.5, JSON.stringify([p.line, p.log, kept.sharp, db.sharp]));

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0);
  await page.context().close();

  console.log('T218 a phone without graphics in workers (iOS 16 and older)');
  const old = await open(browser, { init: () => { delete window.OffscreenCanvas; } });
  listen(old);
  await old.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await setMode(old, 'portrait');
  await old.waitForTimeout(1500);
  await tapAt(old, [0.3, 0.3]);
  check('no ring where the promise could not be kept', (await ring(old)) === null);
  p = await portrait(old);
  const [ob, of] = [await patchStats(old, p.id, BACK), await patchStats(old, p.id, FACE)];
  check('people are still blurred behind', !p.subject && ob.sharp < of.sharp * 0.3, JSON.stringify([p.line, ob.sharp, of.sharp]));
  check('no console errors there either', old.errors.length === 0, old.errors.join(' | '));
}

async function big() {
  console.log('T219 a portrait at full size (5 MP), and what it costs');
  const page = await open(browser, { init: () => { window.__mock.maxDim = 4032; window.__mock.maxFps = 6; } });
  listen(page);
  await page.evaluate(async () => { window.__mock.image = await window.__mock.loadImage('/fx/astronaut.png'); });
  await toPortrait(page);
  // Not while the photo engine starts: that slows down everything else on the graphics processor.
  await page.waitForFunction(() => window.__cam.engine.ready, null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const p = window.__cam.portraits;
    const { photo } = p;
    p.photo = (...a) => {
      window.__mock.maxFps = 0.1; // the camera holds still now: drawing 12 MP test frames would count as well
      let last = performance.now();
      window.__gap = 0;
      window.__tick = setInterval(() => { const t = performance.now(); window.__gap = Math.max(window.__gap, t - last); last = t; }, 4);
      return photo.apply(p, a);
    };
  });
  const p = await portrait(page, 120000); // here the processor does the work of the graphics chip
  const gap = await page.evaluate(() => (clearInterval(window.__tick), Math.round(window.__gap)));
  const [b, f] = [await patchStats(page, p.id, BACK), await patchStats(page, p.id, FACE)];
  console.log('   longest block of the page', gap, 'ms, background and face', b.coarse.toFixed(2), f.coarse.toFixed(2), '|', p.line);
  check('the worker makes it at full size, the background is blurred', p.subject === 'people' && p.w === 1920 && p.h === 2560 && b.coarse < f.coarse * 0.35, JSON.stringify([p.line, p.log, p.w, p.h, b.coarse, f.coarse]));
  check('no console errors at this size', page.errors.length === 0, page.errors.join(' | '));
  await page.context().close();
}

try {
  if (wants('tap')) await tapping();
  if (wants('rest')) await therest();
  if (wants('big')) await big().catch((e) => check('ran to the end', false, e.stack)); // said at once: closing the browser can hang after this
} finally {
  await browser.close();
  stopServer();
}
finish();
