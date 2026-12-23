// Group 12: the gallery and its viewer: gestures, keys, new versions of a capture, sheets and focus.
//   node test/t12.mjs            everything
//   node test/t12.mjs T61 T62    only these parts
import { startServer, stopServer, launch, open, ready, setMode, ctl, check, summary, OUT } from './h.mjs';
import path from 'node:path';
await startServer();
const browser = await launch();
const only = process.argv.slice(2);
const own = []; // messages about Chrome's own video player

/** Counts the addresses of blobs that are in use. */
const countUrls = () => {
  const live = (window.__urls = new Set());
  const make = URL.createObjectURL.bind(URL);
  const drop = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (b) => {
    const u = make(b);
    if (b instanceof Blob) live.add(u);
    return u;
  };
  URL.revokeObjectURL = (u) => {
    live.delete(u);
    drop(u);
  };
};
let page = await open(browser, { init: countUrls, dpr: 2 });
page.setDefaultTimeout(8000);
page.on('console', (m) => m.type() === 'error' && console.log('  error at ' + m.location().url.split('/').pop() + ':' + m.location().lineNumber + '  ' + m.text().slice(0, 100)));

/** One part of the tests. When it stumbles, that counts as a failure and the next part starts afresh. */
async function part(title, fn) {
  const id = title.split(' ')[0];
  if (only.length && !only.includes(id)) return;
  console.log(title);
  try {
    await fn();
  } catch (e) {
    check(id + ' ran to its end', false, String((e && e.message) || e).split('\n').slice(0, 3).join(' '));
    await page.screenshot({ path: path.join(OUT, 'shot-' + id + '-failed.png') }).catch(() => {});
    await page.emulateMedia({ reducedMotion: null });
    await page.reload();
    await ready(page);
  }
  await page.evaluate(() => {
    if (!document.getElementById('dialog').hidden) document.getElementById('dialogno').click();
    if (!document.getElementById('viewer').hidden) document.getElementById('viewback').click();
    if (!document.getElementById('gallery').hidden) document.getElementById('galclose').click();
    return window.__cam.store.clear();
  });
}

/**
 * Put captures into the gallery, the newest first in the list as in the gallery, one minute (or `apart` ms) apart.
 * [w, h, mode] is a photo of that size, 'film' the fixture clip.
 */
const fill = (list, apart = 60000) =>
  page.evaluate(async ([list, apart]) => {
    const jpeg = (c) => new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('no test picture'))), 'image/jpeg', 0.8));
    const small = (source, w, h) => {
      const c = document.createElement('canvas');
      const k = 360 / Math.max(w, h);
      c.width = Math.round(w * k);
      c.height = Math.round(h * k);
      c.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, c.width, c.height);
      return jpeg(c);
    };
    const now = Math.floor(Date.now() / 60000) * 60000 - 60000;
    const uids = [];
    for (const [i, it] of [...list.entries()].reverse()) {
      const created = now - i * apart;
      let rec;
      if (it === 'film') {
        const blob = new Blob([await (await fetch('/fx/clip.mp4')).arrayBuffer()], { type: 'video/mp4' });
        const v = document.createElement('video');
        v.muted = true;
        v.src = URL.createObjectURL(blob);
        await new Promise((r) => (v.onloadeddata = r));
        rec = { type: 'video', mode: 'video', blob, thumb: await small(v, v.videoWidth, v.videoHeight), w: v.videoWidth, h: v.videoHeight, duration: 12 };
        URL.revokeObjectURL(v.src);
      } else {
        const c = document.createElement('canvas');
        [c.width, c.height] = it;
        const g = c.getContext('2d', { willReadFrequently: true }); // drawn without the graphics chip: always there
        g.fillStyle = 'hsl(' + i * 47 + ' 60% 45%)';
        g.fillRect(0, 0, c.width, c.height);
        g.strokeStyle = '#fff';
        g.lineWidth = 6;
        for (let k = 0; k <= 10; k++) {
          g.strokeRect((k * c.width) / 10, -10, 1, c.height + 20);
          g.strokeRect(-10, (k * c.height) / 10, c.width + 20, 1);
        }
        rec = { type: 'image', mode: it[2] || 'photo', blob: await jpeg(c), thumb: await small(c, c.width, c.height), w: c.width, h: c.height };
      }
      uids.unshift(window.__cam.store.add({ ...rec, created }).uid);
    }
    return uids;
  }, [list, apart]);

/** Photos that tell which one they are by their width: 1500, 1510, 1520 … */
const photos = (n) => fill(Array.from({ length: n }, (_, i) => [1500 + 10 * i, 2000]));

async function openAt(i) {
  await page.locator('#gal').tap();
  await page.waitForFunction((i) => document.querySelectorAll('#galgrid .tile').length > i, i, { timeout: 8000 });
  await page.locator('#galgrid .tile').nth(i).tap();
  await page.waitForFunction(() => { const m = document.querySelector('#viewstage .on img, #viewstage .on video'); return m && (m.naturalWidth || m.videoWidth); }, null, { timeout: 8000 });
  await page.waitForTimeout(500); // the sheet slides in
}

/** The picture on show: its place on the stage, which one it is, and what is left of a gesture. */
const pic = () =>
  page.evaluate(() => {
    const m = document.querySelector('#viewstage .on img, #viewstage .on video');
    if (!m) return {}; // nothing on show: no check about a picture holds
    const st = document.getElementById('viewstage');
    const track = st.querySelector('.track');
    const r = m.getBoundingClientRect();
    const s = st.getBoundingClientRect();
    return {
      l: r.left - s.left, t: r.top - s.top, w: r.width, h: r.height, r: s.right - r.right, b: s.bottom - r.bottom, W: s.width, H: s.height, top: s.top,
      n: m.naturalWidth || 'film',
      rest: !st.classList.contains('moving') && !track.style.transform && !m.parentElement.style.transform && !document.getElementById('viewer').classList.contains('pulled'),
      moving: st.classList.contains('moving'),
      alive: st.querySelectorAll('img, video').length,
    };
  });
const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;
const whole = (p) => near(p.w / p.h, p.n === 'film' ? p.w / p.h : p.n / 2000, 0.01) && (near(p.w, p.W) || near(p.h, p.H)) && near(p.l, p.r) && near(p.t, p.b);
const still = () => page.waitForFunction(() => !document.getElementById('viewstage').classList.contains('moving'), null, { timeout: 4000 });
const shown = (id) => page.evaluate((id) => !document.getElementById(id).hidden, id);

// Fingers, with times of their own: how fast a swipe is must not depend on how busy this computer is.
const cdp = await page.context().newCDPSession(page);
let clock = 0;
async function touch(type, points, ms = 16) {
  clock = type === 'touchStart' && points.length ? Math.max(clock + ms, Date.now()) : clock + ms;
  await cdp.send('Input.dispatchTouchEvent', { type, timestamp: clock / 1000, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
}
const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
const painted = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Move fingers from their first to their last places. rest: ms they stay there before they are lifted (0: a flick). */
async function drag(from, to, { steps = 10, rest = 200, lift = true } = {}) {
  await touch('touchStart', from);
  for (let i = 1; i <= steps; i++) await touch('touchMove', from.map((p, f) => mix(p, to[f], i / steps)));
  await painted();
  if (lift) await touch('touchEnd', [], Math.max(rest, 10));
}
const lift = (rest = 200) => touch('touchEnd', [], rest);
async function doubleTap(x, y) {
  for (const wait of [400, 120]) {
    await touch('touchStart', [[x, y]], wait);
    await touch('touchEnd', [], 40);
  }
}

try {
  await part('T60 the viewer shows the whole picture and keeps three at most', async () => {
    await photos(7);
    const before = await page.evaluate(() => window.__urls.size);
    await openAt(2);
    let p = await pic();
    check('the picture is shown whole and centred', p.n === 1520 && whole(p), JSON.stringify(p));
    await page.waitForFunction(() => document.querySelectorAll('#viewstage img').length === 3, null, { timeout: 5000 });
    check('both neighbours are ready', true);
    await page.evaluate(() => {
      window.__most = 0;
      new MutationObserver(() => (window.__most = Math.max(window.__most, document.querySelectorAll('#viewstage img, #viewstage video').length))).observe(document.getElementById('viewstage'), { childList: true, subtree: true });
    });
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(i === 1 ? 400 : 30);
    }
    p = await pic();
    check('arrow keys go through the captures', p.n === 1560, String(p.n));
    check('the last one has no next', await page.locator('#viewnext').isDisabled());
    await page.keyboard.press('ArrowRight');
    check('and the arrow key stays there', (await pic()).n === 1560);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('#viewstage .on img').naturalWidth === 1550);
    const most = await page.evaluate(() => window.__most);
    check('never more than three full pictures', most >= 2 && most <= 3, String(most));
    await page.locator('#viewback').tap();
    await page.locator('#galclose').tap();
    await page.waitForTimeout(1300);
    const after = await page.evaluate(() => window.__urls.size);
    check('all addresses of pictures are given back', after <= before, before + ' -> ' + after);
  });

  await part('T61 swipe to the neighbour', async () => {
    await photos(3);
    await openAt(0);
    const a = await pic();
    await drag([[330, 400]], [[130, 400]], { lift: false });
    let p = await pic();
    check('the picture follows the finger', p.l < a.l - 150 && p.l > a.l - 205 && near(p.t, a.t) && near(p.w, a.w), a.l + ' -> ' + p.l);
    const gap = await page.evaluate(() => {
      const box = (s) => document.querySelector('#viewstage ' + s).getBoundingClientRect();
      return box('.slide:not(.on)').left - box('.slide.on').right;
    });
    check('its neighbour comes in beside it', near(gap, 24, 1), String(gap));
    await page.screenshot({ path: path.join(OUT, 'shot-swipe.png') });
    await lift();
    await still();
    p = await pic();
    check('lifted past a third of the way: the neighbour is shown', p.n === 1510 && whole(p), JSON.stringify(p));
    check('nothing is left of the gesture', p.rest, JSON.stringify(p));
    await drag([[200, 400]], [[110, 400]]);
    await still();
    p = await pic();
    check('a short slow swipe goes back', p.n === 1510 && p.rest, JSON.stringify(p));
    await drag([[200, 400]], [[130, 400]], { steps: 4, rest: 0 });
    await still();
    p = await pic();
    check('a short fast one goes on', p.n === 1520 && p.rest, JSON.stringify(p));
    await drag([[330, 400]], [[130, 400]], { lift: false });
    p = await pic();
    check('behind the last one there is resistance', p.l < -20 && p.l > -110, String(p.l));
    await lift(0);
    await still();
    p = await pic();
    check('and it comes back', p.n === 1520 && p.rest, JSON.stringify(p));
    await drag([[100, 400]], [[300, 410]]);
    await still();
    check('to the right: the one before', (await pic()).n === 1510);
    check('dates and buttons belong to the picture shown', !(await page.locator('#viewprev').isDisabled()) && !(await page.locator('#viewnext').isDisabled()) && /1510\u00d72000/.test(await page.locator('#viewinfo').textContent()));
  });

  await part('T62 pinch', async () => {
    await fill([[3024, 4032]]);
    await openAt(0);
    const a = await pic();
    // The point of the picture between the fingers, as a share of its size.
    const under = (p, x, y) => [(x - p.l) / p.w, (y - p.top - p.t) / p.h];
    const q = under(a, 260, 300);
    await drag([[240, 300], [280, 300]], [[190, 340], [310, 340]], { lift: false });
    let p = await pic();
    const now = under(p, 250, 340);
    check('it grows with the distance of the fingers', near(p.w / a.w, 3, 0.05), String(p.w / a.w));
    check('the point between them stays between them', near(now[0], q[0], 0.01) && near(now[1], q[1], 0.01), q + ' -> ' + now);
    await lift();
    await still();
    p = await pic();
    check('it stays zoomed, without a gap at the edges', near(p.w / a.w, 3, 0.05) && p.l < 1 && p.r < 1 && p.t < 1 && p.b < 1, JSON.stringify(p));
    const layers = await page.evaluate(() => getComputedStyle(document.querySelector('#viewstage .on .pic')).willChange);
    check('at rest it is no layer of its own (drawn sharp)', layers === 'auto', layers);
    await page.screenshot({ path: path.join(OUT, 'shot-zoomed.png') });
    await drag([[180, 400], [220, 400]], [[20, 400], [380, 400]]);
    await still();
    p = await pic();
    const most = (2 * 3024) / (390 * 2); // two screen pixels for one of the picture
    check('no closer than two screen pixels for one of the picture', near(p.w / a.w, most, 0.05), p.w / a.w + ' of ' + most);
    await drag([[20, 400], [380, 400]], [[190, 400], [210, 400]], { lift: false });
    p = await pic();
    check('smaller than whole only while the fingers hold it', p.w < a.w && p.w > a.w * 0.4, String(p.w / a.w));
    await lift();
    await still();
    p = await pic();
    check('then it is whole again', near(p.w, a.w) && near(p.l, a.l) && near(p.t, a.t) && p.rest, JSON.stringify(p));
  });

  await part('T63 pan with soft limits', async () => {
    await photos(2);
    await openAt(0);
    await doubleTap(195, 400);
    await still();
    const a = await pic();
    await drag([[200, 400]], [[150, 460]], { lift: false });
    let p = await pic();
    check('one finger moves the zoomed picture', p.l < a.l - 35 && p.l > a.l - 55 && p.t > a.t + 40, JSON.stringify([a, p]));
    await lift();
    await still();
    check('it stays where it was put', near((await pic()).l, p.l, 3), p.l + ' -> ' + (await pic()).l);
    for (let i = 0; i < 3; i++) await drag([[40, 400]], [[370, 400]], { rest: 200, lift: i < 2 });
    p = await pic();
    check('past the edge it follows less and less', p.l > 10 && p.l < 250, String(p.l));
    await lift();
    await still();
    p = await pic();
    check('and goes back to the edge', near(p.l, 0) && p.r < 0, JSON.stringify(p));
    check('no swipe to the neighbour while zoomed', p.n === 1500);
    const from = p.l;
    await drag([[300, 400]], [[240, 400]], { steps: 4, rest: 0 });
    const early = await pic();
    await still();
    p = await pic();
    check('a flick glides on, inside the limits', p.l < early.l - 5 && p.l < from - 60 && p.r <= 1, [from, early.l, p.l].join(' -> '));
  });

  await part('T64 double tap', async () => {
    await photos(2);
    await openAt(0);
    const a = await pic();
    const q = [(300 - a.l) / a.w, (300 - a.top - a.t) / a.h];
    await doubleTap(300, 300);
    await still();
    let p = await pic();
    check('zooms to 2.5 times when the picture has no more to show', near(p.w / a.w, 2.5, 0.02), String(p.w / a.w));
    check('at the point that was tapped', near(p.l + q[0] * p.w, 300, 3) && near(p.t + p.top + q[1] * p.h, 300, 3), JSON.stringify(p));
    await doubleTap(100, 500);
    await still();
    p = await pic();
    check('and back to the whole picture', whole(p) && p.rest, JSON.stringify(p));
    await touch('touchStart', [[300, 300]], 400);
    await touch('touchEnd', [], 40);
    await touch('touchStart', [[300, 300]], 700);
    await touch('touchEnd', [], 40);
    await painted();
    check('two slow taps are no double tap', whole(await pic()));
    await page.locator('#viewback').tap();
    await page.locator('#galclose').tap();
    await page.evaluate(() => window.__cam.store.clear());
    await fill([[3024, 4032]]);
    await openAt(0);
    await doubleTap(195, 400);
    await still();
    p = await pic();
    check('a big photo: one of its pixels on one of the screen', near(p.w, 3024 / 2, 3), String(p.w));
  });

  await part('T65 pull down to close', async () => {
    await photos(3);
    await openAt(1);
    const a = await pic();
    await drag([[200, 300]], [[210, 360]], { lift: false });
    let p = await pic();
    check('the picture follows down and gets smaller', p.t > a.t + 30 && p.w < a.w, JSON.stringify([a, p]));
    await page.waitForTimeout(350);
    const see = await page.evaluate(() => [getComputedStyle(document.getElementById('viewer'), '::before').opacity, getComputedStyle(document.querySelector('#viewer .sheetfoot')).opacity, document.querySelectorAll('#galgrid .tile img').length].map(Number));
    check('the gallery shows behind it', see[0] < 0.5 && see[1] === 0 && see[2] === 3, see.join(' '));
    await page.screenshot({ path: path.join(OUT, 'shot-pull.png') });
    await lift();
    await still();
    p = await pic();
    check('not far enough: it goes back', (await shown('viewer')) && whole(p) && p.rest, JSON.stringify(p));
    await drag([[200, 300]], [[200, 200]]);
    await still();
    p = await pic();
    check('up does nothing', (await shown('viewer')) && p.rest && whole(p));
    await page.evaluate(() => (window.__tile = document.querySelector('#galgrid .tile')));
    await drag([[200, 300]], [[210, 480]]);
    await page.waitForFunction(() => document.getElementById('viewer').hidden, null, { timeout: 2000 });
    check('far enough: back in the gallery', await shown('gallery'));
    check('whose tiles are the same as before (nothing flickers)', await page.evaluate(() => window.__tile === document.querySelector('#galgrid .tile') && window.__tile.isConnected));
    await page.locator('#galgrid .tile').nth(1).tap();
    await page.waitForTimeout(500);
    p = await pic();
    check('the next one opens as usual', p.n === 1510 && whole(p) && p.rest && (await page.evaluate(() => getComputedStyle(document.getElementById('viewer')).opacity)) === '1', JSON.stringify(p));
  });

  await part('T66 the system takes the finger away', async () => {
    await photos(3);
    await openAt(1);
    for (const [name, from, to] of [
      ['swipe', [[330, 400]], [[100, 400]]],
      ['pull', [[200, 300]], [[200, 520]]],
      ['pinch', [[180, 400], [220, 400]], [[195, 400], [205, 400]]],
    ]) {
      await drag(from, to, { lift: false });
      const p = await pic();
      check(name + ': under way', p.moving && !whole(p), JSON.stringify(p));
      await touch('touchCancel', []);
      await still();
      const q = await pic();
      check(name + ': cancelled, everything is as before', (await shown('viewer')) && q.n === 1510 && whole(q) && q.rest, JSON.stringify(q));
    }
    await drag([[330, 400]], [[130, 400]]);
    await still();
    check('and the next swipe works', (await pic()).n === 1520);
  });

  await part('T67 films keep their controls', async () => {
    await fill([[1500, 2000], 'film', [1510, 2000]]);
    await openAt(1);
    const a = await pic();
    check('a film is shown whole, with controls', a.n === 'film' && whole(a) && (await page.evaluate(() => document.querySelector('#viewstage .on video').controls)), JSON.stringify(a));
    const low = a.top + a.t + a.h - 20;
    await drag([[300, low]], [[80, low]], { lift: false });
    let p = await pic();
    check('a finger on the controls moves nothing', near(p.l, a.l) && !p.moving, JSON.stringify(p));
    await lift();
    const mid = a.top + a.t + a.h * 0.3;
    await drag([[150, mid], [250, mid]], [[100, mid], [330, mid]]);
    const errorsBefore = page.errors.length;
    await page.evaluate(() => document.addEventListener('securitypolicyviolation', (e) => (window.__cspAt = [...(window.__cspAt || []), e.target.tagName || 'document'])));
    await doubleTap(200, mid);
    await page.waitForTimeout(150);
    // Chrome's player answers with arrows that carry an inline style, inside the <video>, where our page has nothing.
    if (await page.evaluate(() => window.__cspAt && window.__cspAt.every((t) => t === 'VIDEO') && window.__csp.length === window.__cspAt.length)) {
      own.push(...page.errors.slice(errorsBefore).filter((t) => /inline style/.test(t)));
      await page.evaluate(() => (window.__csp.length = 0));
    }
    p = await pic();
    check('no zoom on films: pinch and double tap are for the player', near(p.w, a.w) && p.rest, JSON.stringify(p));
    await drag([[330, mid]], [[100, mid]]);
    await still();
    p = await pic();
    check('a clear swipe goes on', p.n === 1510, JSON.stringify(p));
    await page.waitForFunction(() => !document.querySelector('#viewstage video'), null, { timeout: 3000 });
    check('the film that was left is let go', true);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => { const v = document.querySelector('#viewstage .on video'); return v && !v.paused; }, null, { timeout: 5000 });
    check('and plays when it is back', true);
    await drag([[200, mid]], [[200, mid + 200]]);
    await page.waitForFunction(() => document.getElementById('viewer').hidden, null, { timeout: 2000 });
    check('pulling it down closes the viewer', !(await page.evaluate(() => !!document.querySelector('#viewstage video'))));
  });

  await part('T68 one change of the page per frame', async () => {
    await photos(2);
    await openAt(0);
    const r = await page.evaluate(async () => {
      const st = document.getElementById('viewstage');
      const target = st.querySelector('.on img');
      let writes = 0;
      const seen = new Set();
      const mo = new MutationObserver((list) => {
        writes += list.length;
        list.forEach((m) => seen.add(m.target.className));
      });
      const send = (type, x, y, id = 5) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: id === 5, clientX: x, clientY: y }));
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const out = {};
      const run = async (name, moves) => {
        await frame();
        writes = 0;
        mo.observe(st, { attributes: true, attributeFilter: ['style'], subtree: true });
        let frames = 0;
        for (let i = 0; i < 40; i++) {
          for (let k = 0; k < 6; k++) moves(i * 6 + k);
          await frame();
          frames++;
        }
        mo.disconnect();
        out[name] = { writes, frames };
      };
      send('pointerdown', 200, 400);
      await run('swipe', (n) => send('pointermove', 200 - n / 4, 400));
      send('pointercancel', 100, 400);
      await new Promise((r) => setTimeout(r, 500));
      send('pointerdown', 150, 400);
      send('pointerdown', 250, 400, 6);
      await run('pinch', (n) => (send('pointermove', 150 - n / 4, 400), send('pointermove', 250 + n / 4, 400, 6)));
      send('pointerup', 100, 400);
      send('pointerup', 300, 400, 6);
      return { ...out, seen: [...seen] };
    });
    check('swipe: 6 moves in a frame, one write', r.swipe.writes > 30 && r.swipe.writes <= r.swipe.frames + 1, JSON.stringify(r));
    check('pinch: 12 moves in a frame, one write', r.pinch.writes > 30 && r.pinch.writes <= r.pinch.frames + 1, JSON.stringify(r));
  });

  await part('T69 less motion', async () => {
    await photos(2);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openAt(0);
    await drag([[330, 400]], [[130, 400]], { lift: false });
    check('the picture still follows the finger', (await pic()).l < -100);
    await lift();
    await painted();
    const p = await pic();
    const runs = await page.evaluate(() => document.getAnimations().filter((a) => document.getElementById('viewer').contains(a.effect.target)).length);
    check('but nothing flies to its place', runs === 0 && p.n === 1510 && whole(p) && p.rest, runs + ' ' + JSON.stringify(p));
    await doubleTap(200, 400);
    await painted();
    check('double tap: zoomed at once', near((await pic()).w / p.w, 2.5, 0.02));
    await page.emulateMedia({ reducedMotion: null });
  });

  await part('T70 mouse, wheel and keys', async () => {
    await photos(3);
    await openAt(1);
    const a = await pic();
    const menu = await page.evaluate(() => {
      const r = [];
      document.addEventListener('contextmenu', (e) => r.push([e.target.tagName, e.defaultPrevented]), { once: true });
      window.__menu = r;
      return !!r;
    });
    await page.mouse.click(200, 400, { button: 'right' });
    const m = await page.evaluate(() => window.__menu);
    check('the menu of the system (save the picture) is reached', menu && m.length === 1 && m[0][0] === 'IMG' && m[0][1] === false, JSON.stringify(m));
    await page.mouse.move(100, 300);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -100);
    await page.waitForFunction((w) => document.querySelector('#viewstage .on img').getBoundingClientRect().width > w, a.w * 1.5, { timeout: 4000 }).catch(() => {});
    await still();
    let p = await pic();
    const q = (100 - a.l) / a.w; // across only: up and down it stays centred until it is higher than the stage
    check('the wheel zooms in at the pointer', p.w > a.w * 1.5 && near(p.l + q * p.w, 100, 3), JSON.stringify(p));
    await page.mouse.down();
    await page.mouse.move(60, 280, { steps: 4 });
    await painted();
    const d = await pic();
    await page.waitForTimeout(150);
    await page.mouse.up();
    check('the mouse drags the zoomed picture', near(d.l, p.l - 30, 12) && d.t < p.t, p.l + ' -> ' + d.l);
    for (let i = 0; i < 16; i++) await page.mouse.wheel(0, 100);
    await page.waitForFunction((w) => document.querySelector('#viewstage .on img').getBoundingClientRect().width < w, a.w * 1.02, { timeout: 4000 }).catch(() => {});
    await still();
    p = await pic();
    check('and out again to the whole picture', whole(p) && p.rest, JSON.stringify(p));
    await page.keyboard.press('Delete');
    check('Delete asks first', (await shown('dialog')) && /Delete this photo/.test(await page.locator('#dialogmsg').textContent()));
    await page.keyboard.press('ArrowRight');
    check('no keys for the viewer while it asks', (await pic()).n === 1510);
    await page.locator('#dialogyes').click();
    await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile').length === 2, null, { timeout: 5000 });
    check('and then deletes the one on show', (await page.evaluate(async () => (await window.__cam.store.all()).map((r) => r.w).join(' '))) === '1500 1520');
  });

  await part('T71 a capture gets a new version while it is on show', async () => {
    const uids = await photos(3);
    await openAt(1);
    await doubleTap(195, 400);
    await still();
    const a = await pic();
    // A big picture takes a moment to decode: here until the test says so.
    await page.evaluate(() => {
      const decode = (window.__decode = HTMLImageElement.prototype.decode);
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        while (!window.__go) await new Promise((r) => setTimeout(r, 20));
      };
    });
    await page.evaluate(async (uid) => {
      window.__old = document.querySelector('#viewstage .on img').src;
      window.__tiles = [...document.querySelectorAll('#galgrid .tile')];
      const c = document.createElement('canvas');
      c.width = 1510;
      c.height = 2000;
      c.getContext('2d').fillRect(0, 0, 900, 900);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      window.__size = blob.size;
      window.__info = document.getElementById('viewinfo').textContent;
      await window.__cam.store.replace(uid, { blob });
    }, uids[1]);
    await page.waitForFunction(() => document.getElementById('viewinfo').textContent !== window.__info, null, { timeout: 5000 });
    // Meanwhile something else changes, so the gallery reads everything again.
    await page.evaluate((uid) => window.__cam.store.replace(uid, {}), uids[2]);
    await page.waitForFunction(() => window.__cam.store.status().pendingWrites === 0, null, { timeout: 5000 });
    await page.waitForTimeout(300);
    check('until the new one can be drawn, the old one stays', await page.evaluate(() => document.querySelector('#viewstage .on img').src === window.__old));
    await page.evaluate(() => (window.__go = true));
    await page.waitForFunction(() => { const i = document.querySelector('#viewstage .on img'); return i.src !== window.__old && i.naturalWidth; }, null, { timeout: 5000 }).catch(() => {});
    const p = await pic();
    const fresh = await page.evaluate(() => document.querySelector('#viewstage .on img').src !== window.__old);
    check('then the new one takes its place, zoom and position stay', fresh && near(p.w, a.w) && near(p.l, a.l) && near(p.t, a.t) && p.n === 1510, fresh + ' ' + JSON.stringify([a, p]));
    check('the grid behind keeps its tiles', await page.evaluate(() => [...document.querySelectorAll('#galgrid .tile')].every((t, i) => t === window.__tiles[i])));
    await page.evaluate(() => {
      navigator.canShare = () => true;
      navigator.share = async (d) => (window.__shared = d.files.map((f) => f.size));
    });
    await page.locator('#viewsave').tap();
    await page.waitForFunction(() => window.__shared, null, { timeout: 3000 });
    check('Save hands over the new one', await page.evaluate(() => window.__shared[0] === window.__size));
    await page.locator('#dialogno').tap();
    await page.evaluate(async (uid) => {
      window.__old = document.querySelector('#viewstage .on img').src;
      await window.__cam.store.replace(uid, { blob: new Blob(['not a picture'], { type: 'image/jpeg' }) });
    }, uids[1]);
    await page.waitForFunction(() => /\u00b7 1 KB/.test(document.getElementById('viewinfo').textContent), null, { timeout: 5000 });
    await page.waitForTimeout(900);
    const kept = await page.evaluate(async () => {
      const i = document.querySelector('#viewstage .on img');
      const again = new Image(); // its address is still good: "Save to Photos" in the system menu reads it
      const reads = new Promise((r) => ((again.onload = () => r(true)), (again.onerror = () => r(false))));
      again.src = i.src;
      return { same: i.src === window.__old, w: i.naturalWidth, reads: await reads, all: document.querySelectorAll('#viewstage .on img').length };
    });
    check('one that cannot be read does not: the old one stays', kept.same && kept.w === 1510 && kept.reads && kept.all === 1, JSON.stringify(kept));
    await page.evaluate((uid) => window.__cam.store.del(uid), uids[1]);
    await page.waitForFunction(() => document.getElementById('viewer').hidden, null, { timeout: 5000 });
    check('and when it is gone, the viewer closes', (await page.locator('#galgrid .tile').count()) === 2);
    await page.evaluate(() => (HTMLImageElement.prototype.decode = window.__decode));
  });

  /** A share sheet that takes at most `most` files, or does something else. */
  const shareSheet = (most = 99, how = '') =>
    page.evaluate(([most, how]) => {
      window.__shares = [];
      navigator.canShare = (d) => !!(d && d.files && d.files.length);
      navigator.share = (d) => {
        const share = { keys: Object.keys(d).join(), names: d.files.map((f) => f.name), types: d.files.map((f) => f.type), sizes: d.files.map((f) => f.size), inTap: !!window.event && window.event.type === 'click', active: navigator.userActivation.isActive };
        window.__shares.push(share);
        if (how === 'closed') return Promise.reject(new DOMException('Abort due to cancellation of share.', 'AbortError'));
        if (how === 'pending') return window.__shares.length > 1 ? Promise.reject(new DOMException('share() is already in progress', 'InvalidStateError')) : new Promise(() => {});
        if (d.files.length > most) return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
        return Promise.resolve();
      };
    }, [most, how]);
  const shares = () => page.evaluate(() => window.__shares);
  const question = async () => ((await shown('dialog')) ? page.locator('#dialogmsg').textContent() : '');
  const asked = () => page.waitForFunction(() => !document.getElementById('dialog').hidden, null, { timeout: 3000 });
  const tile = (i) => page.locator('#galgrid .tile').nth(i);
  const openGallery = async (n) => {
    await page.locator('#gal').tap();
    await page.waitForFunction((n) => document.querySelectorAll('#galgrid .tile img').length === n, n, { timeout: 8000 });
    await page.waitForTimeout(500);
  };
  const texts = () => page.evaluate(() => Object.fromEntries(['galtitle', 'galall', 'galdel', 'galsave'].map((id) => [id, document.getElementById(id).textContent])));

  await part('T73 choose several, save and delete them together', async () => {
    await fill([[600, 800], [600, 800], 'film', [600, 800], [600, 800]], 100);
    await shareSheet();
    await openGallery(5);
    await page.screenshot({ path: path.join(OUT, 'shot-grid.png') });
    await page.locator('#galselect').tap();
    let t = await texts();
    check('nothing is chosen at first', t.galtitle === 'Select captures' && (await page.locator('#galsave').isDisabled()) && (await page.locator('#galdel').isDisabled()), JSON.stringify(t));
    await tile(0).tap();
    await tile(2).tap();
    t = await texts();
    const pressed = () => page.evaluate(() => [...document.querySelectorAll('#galgrid .tile')].map((n) => n.getAttribute('aria-pressed')).join(' '));
    check('tapping tiles chooses them', t.galtitle === '2 selected' && t.galsave === 'Save 2' && t.galdel === 'Delete 2' && (await pressed()) === 'true false true false false', JSON.stringify(t) + (await pressed()));
    check('and does not open them', !(await shown('viewer')));
    await page.screenshot({ path: path.join(OUT, 'shot-select.png') });
    await tile(2).tap();
    check('a second tap takes it back', (await texts()).galtitle === '1 selected');
    await page.locator('#galall').tap();
    t = await texts();
    check('All chooses all', t.galtitle === '5 selected' && t.galall === 'None', JSON.stringify(t));
    await page.locator('#galsave').tap();
    await asked();
    let s = await shares();
    check('one share with all files, right inside the tap', s.length === 1 && s[0].names.length === 5 && s[0].inTap && s[0].active, JSON.stringify(s));
    check('nothing but the files is handed over', s[0].keys === 'files');
    check('the usual names, none of them twice', s[0].names.every((n) => /^(IMG_\d{8}_\d{6}(_\d)?\.jpg|VID_\d{8}_\d{6}\.mp4)$/.test(n)) && new Set(s[0].names).size === 5, s[0].names.join(' '));
    check('asks once whether to remove them', /Saved\? Remove these 5 from this temporary gallery now\?/.test(await question()), await question());
    await page.locator('#dialogno').tap();
    check('"Keep" keeps them and ends the choosing', (await tile(0).getAttribute('aria-pressed')) === null && (await texts()).galtitle === 'Gallery (5)');

    await shareSheet(99, 'closed');
    await page.locator('#galselect').tap();
    await tile(1).tap();
    await tile(3).tap();
    await page.locator('#galsave').tap();
    await page.waitForTimeout(300);
    check('share sheet closed without saving: no question, the choice stays', (await question()) === '' && (await texts()).galtitle === '2 selected');
    await page.locator('#galdel').tap();
    check('Delete asks', /Delete these 2 captures\?/.test(await question()), await question());
    await page.locator('#dialogyes').tap();
    await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile').length === 3, null, { timeout: 5000 });
    check('and deletes exactly those', (await page.evaluate(async () => (await window.__cam.store.all()).map((r) => r.type).join(' '))) === 'image video image');
  });

  await part('T74 a set that is too much for one share', async () => {
    await fill(Array(5).fill([600, 800]), 1000);
    await shareSheet(2);
    await openGallery(5);
    await page.locator('#galselect').tap();
    await page.locator('#galall').tap();
    await page.locator('#galsave').tap();
    await asked();
    const said = [];
    for (let i = 0; i < 9 && !/^Saved/.test(await question()); i++) {
      said.push(await question());
      await page.locator('#dialogyes').tap();
      await page.waitForTimeout(150);
    }
    const s = await shares();
    check('refused: it says so and offers smaller parts', /did not take 5 at once\. Save the first 3 now\?/.test(said[0]) && /did not take 3 at once\. Save the first 2 now\?/.test(said[1]), said.join(' | '));
    check('and goes on until all are through', s.map((x) => x.names.length).join(' ') === '5 3 2 2 1', s.map((x) => x.names.length).join(' ') + ' | ' + said.join(' | '));
    check('every share runs in a tap', s.every((x) => x.active));
    check('each file went through once, under its own name', new Set(s.slice(2).flatMap((x) => x.names)).size === 5);
    check('one question at the end, for all of them', /these 5 /.test(await question()), await question());
    await page.locator('#dialogyes').tap();
    await page.waitForFunction(() => /Nothing captured/.test(document.getElementById('galgrid').textContent), null, { timeout: 5000 });
    check('Remove empties the gallery', true);
    await page.locator('#galclose').tap();

    await fill(Array(3).fill([600, 800]), 1000);
    await shareSheet();
    await page.evaluate(() => Object.defineProperty(File.prototype, 'size', { configurable: true, get: () => 90e6 }));
    await openGallery(3);
    await page.locator('#galselect').tap();
    await page.locator('#galall').tap();
    await page.locator('#galsave').tap();
    await asked();
    check('too many bytes: it says so before', /3 captures are too much for one go\. Save the first 2 now\?/.test(await question()) && (await shares()).length === 0, await question());
    await page.locator('#dialogyes').tap();
    await page.waitForTimeout(200);
    check('then the rest', /2 of 3 are done\. Save the next one now\?/.test(await question()), await question());
    await page.locator('#dialogno').tap();
    await page.waitForTimeout(200);
    check('stopped half-way: only the saved ones are offered for removal', /these 2 /.test(await question()), await question());
    await page.evaluate(() => delete File.prototype.size);
  });

  await part('T75 a share that never ends blocks nothing', async () => {
    await photos(1);
    await shareSheet(99, 'pending');
    await openAt(0);
    await page.locator('#viewsave').tap();
    await page.locator('#viewsave').tap();
    check('a double tap opens one share sheet', (await shares()).length === 1);
    await page.waitForTimeout(2700);
    await page.locator('#viewsave').tap();
    await page.waitForTimeout(200);
    check('a later try reaches the system again', (await shares()).length === 2);
    check('says what still works; no download, no question', /Touch and hold the photo/.test(await page.locator('#toast').textContent()) && (await question()) === '');
    await page.locator('#viewback').tap();
    check('and the viewer can be left', !(await shown('viewer')));
  });

  await part('T76 focus, names and Escape', async () => {
    await fill([[600, 800], 'film', [600, 800, 'night']]);
    const state = () => page.evaluate(() => ({ at: document.activeElement.id || document.activeElement.className, inert: ['app', 'gallery', 'viewer', 'settings', 'dialog'].filter((id) => document.getElementById(id).inert).join(' ') }));
    const at = async (name, where, inert) => {
      await page.waitForTimeout(60);
      const s = await state();
      check(name, s.at === where && (inert == null || s.inert === inert), JSON.stringify(s));
    };
    await openGallery(3);
    await at('the gallery takes the focus, the camera behind it is out of reach', 'gallery', 'app viewer settings dialog');
    const names = await page.evaluate(() => [...document.querySelectorAll('#galgrid .tile')].map((n) => n.getAttribute('aria-label')));
    check('tiles say what they are', /^Photo, \d{1,2}:\d\d/.test(names[0]) && /^Video, 12 seconds, \d{1,2}:\d\d/.test(names[1]) && /^Photo, night, \d{1,2}:\d\d/.test(names[2]), names.join(' | '));
    check('and so does the gallery button', (await page.locator('#gal').getAttribute('aria-label')) === 'Open gallery, 3 captures');
    await tile(0).tap();
    await at('the viewer takes it, the gallery is out of reach', 'viewer', 'app gallery settings dialog');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.locator('#viewdel').focus();
    await page.keyboard.press('Enter');
    await at('a question takes it, on Cancel when something would be deleted', 'dialogno', 'app gallery viewer settings');
    await page.keyboard.press('Escape');
    await at('Escape closes the question only, and the focus goes back', 'viewdel', 'app gallery settings dialog');
    check('nothing was deleted', (await page.evaluate(() => window.__cam.store.count())) === 3 && (await shown('viewer')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(60);
    check('next the viewer: back on the tile of the capture that was shown', !(await shown('viewer')) && (await page.evaluate(() => [...document.querySelectorAll('#galgrid .tile')].indexOf(document.activeElement))) === 2);
    await page.locator('#galselect').tap();
    await page.keyboard.press('Escape');
    check('while choosing, Escape ends that first', (await shown('gallery')) && !(await shown('galpick')) && (await shown('galselect')));
    await page.keyboard.press('Escape');
    await at('then the gallery: back on its button, and nothing is out of reach', 'gal', '');
    await ctl(page, 'settings').tap();
    await page.waitForFunction(() => document.querySelector('.diag'));
    await at('the settings take the focus', 'settings', 'app gallery viewer dialog');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(60);
    check('and give it back to their button, drawn anew', !(await shown('settings')) && (await page.evaluate(() => document.activeElement.dataset.id)) === 'settings');
    await ctl(page, 'settings').tap();
    await page.waitForFunction(() => document.querySelector('.diag'));
    await page.locator('#setclose').tap();
    await page.waitForTimeout(150);
    check('after a tap as well', !(await shown('settings')) && (await page.evaluate(() => document.activeElement.dataset.id)) === 'settings', await page.evaluate(() => document.activeElement.outerHTML.slice(0, 80)));
  });

  await part('T77 messages are read out', async () => {
    await photos(1);
    await shareSheet(99, 'pending');
    await openAt(0);
    await page.evaluate(() => (navigator.share = () => Promise.reject(new DOMException('share() is already in progress', 'InvalidStateError'))));
    await page.locator('#viewsave').tap();
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => {
      const line = document.getElementById('say');
      return { text: line.textContent, role: line.getAttribute('role'), there: line.getClientRects().length > 0, reach: !line.closest('[inert], [aria-hidden]'), twice: !document.getElementById('toast').closest('[aria-hidden]') };
    });
    check('the line for screen readers has the message', /Touch and hold/.test(s.text) && s.role === 'status' && s.there && s.reach, JSON.stringify(s));
    check('and it is not read twice', !s.twice);
  });

  await part('T78 iOS 16.2 to 16.7 have no "Save Image" in the share sheet', async () => {
    const main = page;
    page = await open(browser, { init: () => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1' }) });
    try {
      await fill([[600, 800], 'film', [600, 800]]);
      await shareSheet();
      await openGallery(3);
      await tile(0).tap();
      await page.locator('#viewsave').tap();
      await page.waitForTimeout(200);
      check('a photo: the way that works, instead of the sheet', (await shares()).length === 0 && /Touch and hold the photo, then tap Save to Photos/.test(await page.locator('#toast').textContent()));
      check('and no question about removing it', (await question()) === '');
      await page.locator('#viewnext').tap();
      await page.locator('#viewsave').tap();
      await asked();
      check('a film is shared as ever', (await shares()).length === 1 && (await shares())[0].names[0].startsWith('VID_'));
      await page.locator('#dialogno').tap();
      await page.locator('#viewback').tap();
      await page.locator('#galselect').tap();
      await page.locator('#galall').tap();
      await page.locator('#galsave').tap();
      await asked();
      const s = (await shares())[1];
      check('several: only the film is shared, and it says why', s.names.length === 1 && s.names[0].startsWith('VID_') && /one at a time/.test(await page.locator('#toast').textContent()) && /Remove it /.test(await question()), JSON.stringify(s) + (await question()));
      check('no errors there either', page.errors.length === 0, page.errors.join(' | '));
    } finally {
      await page.context().close();
      page = main;
    }
  });

  await part('T79 an enhanced film: its two versions', async () => {
    const [uid] = await fill(['film', [600, 800]], 1000);
    const [better, original] = await page.evaluate(async (uid) => {
      const { store } = window.__cam;
      const r = await store.get(uid);
      const n = await store.replace(uid, { blob: new Blob([r.blob, new Uint8Array([0, 0, 0x13, 0x88]), 'free', new Uint8Array(4992)], { type: 'video/mp4' }), original: r.blob });
      window.__sizes = new Map(); // of the files behind the addresses: the page's policy does not let us fetch those
      const make = URL.createObjectURL;
      URL.createObjectURL = (b) => { const url = make.call(URL, b); window.__sizes.set(url, b.size); return url; };
      return [n.blob.size, r.blob.size];
    }, uid);
    await shareSheet();
    await openAt(0);
    const version = (name) => page.locator('#viewer .enhance button', { hasText: name });
    const film = () => page.evaluate(async () => {
      const v = document.querySelector('#viewstage .on video');
      return { at: v.currentTime, ready: v.readyState, size: window.__sizes.get(v.src) };
    });
    const ready = () => page.waitForFunction(() => { const v = document.querySelector('#viewstage .on video'); return v && v.readyState >= 2 && !v.seeking; }, null, { timeout: 5000 });
    await page.evaluate(() => { const v = document.querySelector('#viewstage .on video'); v.pause(); v.currentTime = 1.2; });
    await ready();
    await version('Original').tap();
    await ready();
    let f = await film();
    check('Original goes on at the same place of the film', f.size === original && near(f.at, 1.2, 0.35), JSON.stringify(f));
    await page.evaluate(() => { const [a, b] = ['Enhanced', 'Original'].map((t) => [...document.querySelectorAll('#viewer .enhance button')].find((x) => x.textContent === t)); a.click(); b.click(); });
    await ready();
    f = await film();
    check('also after two switches in a row', f.size === original && near(f.at, 1.2, 0.6), JSON.stringify(f));

    await page.locator('#viewsave').tap();
    await asked();
    check('saving the original: the question says that the enhanced one goes too', /The enhanced version was not in this save and is deleted too\./.test(await question()), await question());
    check('and Keep is the one that Enter takes', await page.evaluate(() => document.activeElement.id === 'dialogno'));
    await page.locator('#dialogno').tap();
    await page.locator('#viewback').tap();
    await page.locator('#galselect').tap();
    await tile(0).tap();
    await page.locator('#galsave').tap();
    await asked();
    const s = await shares();
    check('from the gallery the enhanced one is saved', s[1] && s[1].sizes[0] === better, JSON.stringify([s, better, original]));
    check('and the question says that the recording goes too', /The original recording was not in this save and is deleted too\./.test(await question()), await question());
    await page.locator('#dialogno').tap();
  });

  await part('T80 a small phone, and fingers', async () => {
    const was = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 553 }); // iPhone SE, with the bars of Safari
    await ctl(page, 'aspect').tap(); // 16:9
    await ctl(page, 'ev').tap();
    await page.waitForTimeout(400);
    const [f, r] = await page.evaluate(() => ['finder', 'tray'].map((id) => document.querySelector('#' + id + (id === 'tray' ? ' input[type=range]' : '')).getBoundingClientRect().toJSON()));
    check('the exposure slider fits into a narrow viewfinder', r.width > 100 && r.left >= f.left && r.right <= f.right, JSON.stringify([f.left, f.right, r.left, r.right]));
    await ctl(page, 'ev').tap();
    await ctl(page, 'aspect').tap();
    await ctl(page, 'aspect').tap(); // back to 4:3
    await page.setViewportSize(was);
    // 18 px from the middle: outside of the pill, inside of the 44 px that a finger needs.
    const beside = (id) => page.evaluate((id) => {
      const b = document.getElementById(id).getBoundingClientRect();
      return [-18, 18].map((d) => document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2 + d).id).join();
    }, id);
    await page.evaluate(() => (document.getElementById('qr').hidden = false));
    check('a tap close to "Open" and "Copy" of a QR code counts', (await beside('qropen')) === 'qropen,qropen' && (await beside('qrcopy')) === 'qrcopy,qrcopy', (await beside('qropen')) + ' ' + (await beside('qrcopy')));
    await page.evaluate(() => (document.getElementById('qr').hidden = true));
    await photos(1);
    await openGallery(1);
    check('and one close to "Clear all"', (await beside('galclear')) === 'galclear,galclear', await beside('galclear'));
  });

  await part('T72 the camera goes on when a sheet closes', async () => {
    await setMode(page, 'portrait');
    const live = () => page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 25000 });
    await live();
    await page.locator('#gal').tap();
    await page.waitForTimeout(300);
    check('the live effect rests behind the gallery', await page.evaluate(() => document.getElementById('fx').hidden));
    await page.locator('#galclose').tap();
    await live();
    check('and is back when the gallery closes', true);
    await ctl(page, 'settings').tap();
    await page.waitForTimeout(300);
    await page.locator('#setclose').tap();
    await live();
    check('and when the settings close', true);
    await setMode(page, 'photo');
  });

  const errors = page.errors.filter((t) => !own.includes(t));
  check('no console errors', errors.length === 0, errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  await browser.close();
  stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
