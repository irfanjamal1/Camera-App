// Group 18: Pano with a camera that turns in a hand: seams, exposure changes, warnings, losing and finding the thread.
import { startServer, stopServer, launch, open, count, waitCount, waitIdle, records, setMode, shutter, check, summary, dump } from './h.mjs';
import { turningCamera, compareWithScene } from './turn.mjs';
const parts = process.argv.slice(2).filter((a) => /^[a-z]$/.test(a)); // node test/t18.mjs a b: only these parts
const part = (name, text) => (!parts.length || parts.includes(name)) && (console.log('T18' + name + ' ' + text), true);
await startServer();
const browser = await launch();
try {
  const page = await open(browser);
  await turningCamera(page);
  await setMode(page, 'pano');
  await page.evaluate(() => {
    window.__hints = [];
    new MutationObserver(() => window.__hints.push(document.getElementById('hint').textContent)).observe(document.getElementById('hint'), { childList: true, characterData: true, subtree: true });
  });
  const set = (o) => page.evaluate((o) => void Object.assign(window.__turn, o), o);
  const begin = async (x, y = 0) => {
    await set({ x, y, roll: 0, light: 1, speed: 0, hand: null });
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.__hints.length = 0; });
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    await page.waitForTimeout(300);
  };
  let n = 0; // pictures so far
  const end = async () => {
    n++;
    const x = await page.evaluate(() => { const t = window.__turn; t.speed = 0; t.hand = null; return t.x; });
    await page.waitForTimeout(250);
    if (await page.evaluate(() => !!window.__cam.session)) await shutter(page);
    await waitIdle(page, 40000);
    await waitCount(page, n, 10000);
    return { x, rec: (await records(page))[0] };
  };
  const whole = (c) => check('no empty place along the edges', c.black === 0, c.black + ' black pixels');
  const joined = (what, c, most = 2, worst = 4) => check(what + ': neighbouring places stay together', c.jump.n > 60 && c.jump.p95 < most && c.jump.max < worst, JSON.stringify(c.jump));
  const hints = () => page.evaluate(() => window.__hints.filter((h) => /slower|higher|lower|thread|detail/i.test(h)));

  if (part('a', 'a hand-held sweep: uneven speed, up and down, a little roll, changing exposure')) {
    await begin(900);
    await page.evaluate(() => {
      const t0 = performance.now();
      window.__turn.hand = (t, now) => {
        const s = (now - t0) / 1000;
        t.speed = 330 * Math.min(1, s / 0.5) * (1 + 0.25 * Math.sin(4.4 * s));
        t.y = 26 * Math.sin(1.1 * s) + 2 * Math.sin(8 * s);
        t.roll = 0.012 * Math.sin(1.3 * s) + 0.002 * Math.sin(9 * s);
        const step = (a) => Math.min(1, Math.max(0, (s - a) / 0.3));
        t.light = 1 - 0.25 * step(1.5) + 0.3 * step(3.2);
      };
    });
    await page.waitForTimeout(5200);
    const during = await page.evaluate(() => {
      const p = document.getElementById('panoprev');
      const d = p.getContext('2d').getImageData(0, 0, p.width, p.height).data;
      let right = 0;
      for (let x = 0; x < p.width; x++) if (d[(48 * p.width + x) * 4 + 3] > 0) right = x;
      return { right, tiles: window.__cam.session.pano.tiles.size };
    });
    const r = await end();
    await dump(page, r.rec.id, 'out-t18-hand.jpg');
    const c = await compareWithScene(page, r.rec.id, 900, r.x);
    console.log('  ', JSON.stringify(c), JSON.stringify(during));
    check('width matches the angle turned', Math.abs(c.w - c.expect) < c.expect * 0.02, c.w + ' vs ' + c.expect);
    check('picture matches the scene', c.zncc > 0.9, String(c.zncc));
    joined('seams', c);
    whole(c);
    check('changing exposure leaves no visible step', c.light < 0.035, String(c.light));
    check('little height is lost', c.h > 1280 * 0.88, c.h + ' of 1280');
    check('no warning during a decent sweep', (await hints()).length === 0, JSON.stringify(await hints()));
    check('the miniature grows with the sweep', during.right > 100 && during.right < 400, JSON.stringify(during));
    check('memory only for what has been swept', during.tiles >= 2 && during.tiles <= 4, String(during.tiles));
  }

  if (part('b', 'phone aimed upwards, to the left')) {
    await begin(3600, -150);
    await set({ speed: -330 });
    await page.waitForTimeout(4500);
    const r = await end();
    await dump(page, r.rec.id, 'out-t18-up.jpg');
    const c = await compareWithScene(page, r.rec.id, 3600, r.x, -150);
    console.log('  ', JSON.stringify(c));
    check('width matches the angle turned there too', Math.abs(c.w - c.expect) < c.expect * 0.02, c.w + ' vs ' + c.expect);
    joined('aimed up by 9 degrees', c, 4, 8); // such a picture leans by a degree or two, which blurs the comparison; torn places count 24
    whole(c);
  }

  if (part('c', 'losing the thread and picking it up again')) {
    await begin(900);
    await set({ speed: 330 });
    await page.waitForTimeout(2500);
    const at = await page.evaluate(() => { const t = window.__turn; t.speed = 0; return t.x; });
    await page.waitForTimeout(150);
    await set({ x: at + 1500 }); // a jerk: far away from one frame to the next
    await page.waitForTimeout(1100);
    check('says what to do when the thread is lost', (await hints()).some((h) => /turn back/i.test(h)), JSON.stringify(await hints()));
    await set({ x: at - 60 });
    await page.waitForTimeout(400);
    await set({ speed: 330 });
    await page.waitForTimeout(2300);
    const r = await end();
    await dump(page, r.rec.id, 'out-t18-lost.jpg');
    const c = await compareWithScene(page, r.rec.id, 900, r.x);
    console.log('  ', JSON.stringify(c));
    check('the sweep goes on in the right place', Math.abs(c.w - c.expect) < c.expect * 0.02, c.w + ' vs ' + c.expect);
    joined('after the jerk', c);
    whole(c);
  }

  if (part('d', 'warnings come when they are needed, once')) {
    await begin(900);
    await set({ speed: 1050 });
    await page.waitForTimeout(1300);
    await set({ speed: 200 });
    await page.waitForTimeout(500);
    const fast = await hints();
    await end();
    check('too fast: asks to go slower, once', fast.length === 1 && /slower/i.test(fast[0]), JSON.stringify(fast));
    await begin(900);
    await page.evaluate(() => { const t0 = performance.now(); window.__turn.hand = (t, now) => { t.speed = 300; t.y = Math.min(190, (now - t0) / 14); }; });
    await page.waitForTimeout(3000);
    const low = await hints();
    await end();
    check('drifting down: asks to aim higher, once', low.length === 1 && /higher/i.test(low[0]), JSON.stringify(low));
  }

  if (part('e', 'a little the wrong way first, and a little back at the end')) {
    await begin(1500);
    await set({ speed: -220 });
    await page.waitForTimeout(500);
    await set({ speed: 330 });
    await page.waitForTimeout(3600);
    const far = await page.evaluate(() => { const t = window.__turn; t.speed = 0; return t.x; });
    await page.waitForTimeout(300);
    await set({ x: far - 130 });
    const r = await end();
    await dump(page, r.rec.id, 'out-t18-back.jpg');
    const c = await compareWithScene(page, r.rec.id, 1550, far);
    console.log('  ', JSON.stringify(c));
    check('the picture runs from the turning point to the farthest one', Math.abs(c.w - c.expect) < 60, c.w + ' vs ' + c.expect);
    joined('there and back', c);
    whole(c);
  }

  if (part('f', 'no memory for the next piece: ends by itself, keeps what there is, controls are free')) {
    await begin(900);
    await set({ speed: 330 });
    await page.waitForTimeout(1800);
    await page.evaluate(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      window.__give = () => (HTMLCanvasElement.prototype.getContext = real);
      HTMLCanvasElement.prototype.getContext = function (...a) { return this.width === 1024 ? null : real.apply(this, a); };
    });
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => ({ session: !!window.__cam.session, bar: document.getElementById('panobar').hidden, toast: document.getElementById('toast').textContent }));
    await page.evaluate(() => window.__give());
    await set({ speed: 0 });
    n++;
    await waitIdle(page, 40000);
    await waitCount(page, n, 10000);
    const rec = (await records(page))[0];
    check('the sweep ended by itself and says why', !after.session && after.bar && /memory/.test(after.toast), JSON.stringify(after));
    check('what was swept is kept', rec.mode === 'pano' && rec.w > 960 && rec.w < 2200 && rec.h > 1200, rec.w + 'x' + rec.h);
  }

  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
