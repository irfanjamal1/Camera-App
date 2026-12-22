// Group 16: QR codes read in a worker, what the banner shows of a link, and the quiet offer of Night in the dark.
//   node test/t16.mjs            all
//   node test/t16.mjs plain qr   only these parts: plain, qr, old, night
import fs from 'node:fs';
import path from 'node:path';
import { startServer, stopServer, launch, open, setMode, ctl, check, summary, OUT, REPO } from './h.mjs';
import { qrCode } from './qrgen.mjs';
import { qrLabel } from '../src/qr.js';
import { look } from '../src/qr-worker.js';
import { NightOffer } from '../src/dark.js';

const parts = process.argv.slice(2);
const part = (name) => !parts.length || parts.includes(name);

// ------------------------------------------------------------------------------------------------ plain functions

/** A 480 x 640 picture of a code as RGBA: `size` = share of the width, `turn` in degrees. */
function picture(text, { size = 0.4, turn = 0, light = 220, dark = 30, inverted = false } = {}) {
  const rows = text ? qrCode(text) : [];
  const n = rows.length;
  const d = new Uint8ClampedArray(480 * 640 * 4).fill(255);
  const c = Math.cos((turn * Math.PI) / 180);
  const s = Math.sin((turn * Math.PI) / 180);
  const m = (480 * size) / n;
  for (let y = 0; y < 640; y++) {
    for (let x = 0; x < 480; x++) {
      let sum = 0;
      for (let k = 0; k < 9; k++) {
        const u = x + ((k % 3) + 0.5) / 3 - 240;
        const v = y + (Math.floor(k / 3) + 0.5) / 3 - 320;
        const row = rows[Math.floor((v * c - u * s) / m + n / 2)];
        const on = !!(row && row[Math.floor((u * c + v * s) / m + n / 2)]);
        sum += on !== inverted ? dark : light;
      }
      d.fill(sum / 9, (y * 480 + x) * 4, (y * 480 + x) * 4 + 3);
    }
  }
  return d;
}
const read = (text, o) => look(picture(text, o), 480, 640);

if (part('plain')) {
  console.log('T160 what is read and what is shown');
  const url = 'https://example.com/hello';
  const seen = { plain: read(url), turned: read(url, { turn: 27 }), small: read(url, { size: 0.14 }), dim: read(url, { dark: 8, light: 40 }), inverted: read(url, { inverted: true }) };
  for (const [name, r] of Object.entries(seen)) check('a code is read at the first look: ' + name, r.text === url && r.near, JSON.stringify(r));
  const none = read('');
  check('an empty picture has no code, and its brightness is right', none.text === null && !none.near && Math.abs(none.luma - 220) < 2, JSON.stringify(none));

  const l = (t) => qrLabel(t);
  check('a link: host and path apart', l('https://example.com/hello?x=1').host === 'example.com' && l('https://example.com/hello?x=1').rest === '/hello', JSON.stringify(l('https://example.com/hello?x=1')));
  check('a look-alike host shows its real name', l('https://\u0430pple.com/id').host === 'xn--pple-43d.com', JSON.stringify(l('https://\u0430pple.com/id')));
  check('no link: script, a name before the host, plain text', ['javascript:alert(1)', 'https://apple.com@evil.example/', 'WIFI:S:x;;'].every((t) => l(t).host === undefined && l(t).text === t));
  check('invisible and direction characters are taken out', l('abc\u202egpj.exe\u0000').text === 'abc gpj.exe', JSON.stringify(l('abc\u202egpj.exe\u0000')));

  /** Plays a list of [seconds, brightness] at one look a second and notes when the offer comes and goes. */
  const play = (list, offer, log = []) => {
    const o = offer || new NightOffer((on) => log.push([on ? 'on' : 'off', play.t - 1]));
    for (const [sec, luma] of list) for (let i = 0; i < sec; i++) o.see(luma, play.t++ * 1000);
    return log;
  };
  play.t = 0;
  check('Night is offered after two seconds in the dark, for twelve', JSON.stringify(play([[5, 120], [20, 20]])) === '[["on",7],["off",19]]');
  play.t = 0;
  const log = [];
  const o = new NightOffer((on) => log.push(on ? 'on' : 'off'));
  play([[600, 20]], o);
  check('unanswered it stays away for ten minutes', log.join() === 'on,off', log.join());
  play([[20, 20]], o);
  check('and may come back after that', log.join() === 'on,off,on', log.join());
  play.t = 0;
  check('it ends when it gets bright', JSON.stringify(play([[5, 20], [5, 90]])) === '[["on",2],["off",5]]');
  play.t = 0;
  check('no flicker around the limits, no offer for a short dark moment', play([[20, 50], [2, 40], [5, 70], [2, 40], [30, 58]]).length === 0);
  const app = fs.readdirSync(path.join(REPO, 'assets')).filter((f) => /^(app|chunk)-.*\.js$/.test(f)).map((f) => fs.readFileSync(path.join(REPO, 'assets', f), 'utf8')).join('');
  check('the reader is not in the scripts of the page', !app.includes('attemptBoth') && app.includes('assets/qr-worker-'));
}

// ------------------------------------------------------------------------------------------------ in the app

/** Puts a code (or an empty wall) in front of the simulated camera. */
const show = (page, text, o = {}) =>
  page.evaluate(
    async ([rows, o]) => {
      const c = document.createElement('canvas');
      c.width = 960;
      c.height = 1280;
      const g = c.getContext('2d');
      const [paper, ink] = o.inverted ? ['#101010', '#f0f0f0'] : ['#f0f0f0', '#101010'];
      g.fillStyle = paper;
      g.fillRect(0, 0, 960, 1280);
      g.translate(480, 640);
      g.fillStyle = ink;
      const m = 480 / rows.length;
      rows.forEach((r, y) => r.forEach((v, x) => v && g.fillRect((x - rows.length / 2) * m, (y - rows.length / 2) * m, m + 0.4, m + 0.4)));
      window.__mock.image = await createImageBitmap(c);
    },
    [text ? qrCode(text) : [], o]
  );
const banner = (page, want, ms = 9000) =>
  page.waitForFunction((w) => (w === null ? document.getElementById('qr').hidden : !document.getElementById('qr').hidden && document.getElementById('qrtext').textContent.startsWith(w)), want, { timeout: ms }).then(() => true, () => false);
const bannerText = (page) => page.evaluate(() => (document.getElementById('qr').hidden ? '(hidden)' : document.getElementById('qrtext').textContent));
const looks = (page) => page.evaluate(() => window.__cam.lookout.stats.looks);
const offered = (page, on, ms) => page.waitForFunction((on) => document.getElementById('offer').hidden !== on, on, { timeout: ms }).then(() => true, () => false);

if (part('qr') || part('old') || part('night')) {
  await startServer();
  const browser = await launch();
  try {
    if (part('qr')) {
      console.log('T161 the banner');
      const page = await open(browser);
      await show(page, 'https://example.com/hello');
      check('a code in view is shown', await banner(page, 'example.com/hello'), await bannerText(page));
      await show(page, 'https://signin.example.com.account-check.an-unknown-site.example/a/long/path/that/does/not/fit/next/to/the/buttons', { inverted: true });
      check('light on dark is read too', await banner(page, 'signin.'), await bannerText(page));
      const box = await page.evaluate(() => {
        const [host, rest] = document.getElementById('qrtext').children;
        const f = document.getElementById('finder').getBoundingClientRect();
        const inside = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= f.left && r.right <= f.right && r.top >= f.top && r.bottom <= f.bottom; };
        return { host: host.textContent, whole: host.scrollWidth <= host.clientWidth + 1 && host.scrollHeight <= host.clientHeight + 1 && inside(host), cut: rest.scrollWidth > rest.clientWidth, buttons: inside(document.getElementById('qropen')) && inside(document.getElementById('qrcopy')), name: document.getElementById('qropen').getAttribute('aria-label') };
      });
      await page.screenshot({ path: path.join(OUT, 't16-host.png') });
      check('a long link loses its path, never a part of its host', box.whole && box.cut && box.buttons && box.host.endsWith('an-unknown-site.example'), JSON.stringify(box));
      check('the button says where it leads', box.name === 'Open ' + box.host, box.name);
      await show(page, 'javascript:alert(document.domain)');
      check('a script is shown as text, with nothing to open', (await banner(page, 'javascript:')) && !(await page.locator('#qropen').isVisible()), await bannerText(page));

      console.log('T162 when it looks, and what that costs the page');
      await show(page, '');
      check('the banner goes when the code has left', await banner(page, null));
      const a = await looks(page);
      await page.waitForTimeout(4000);
      const b = await looks(page);
      check('about one look a second', b - a >= 2 && b - a <= 5, `${b - a} in 4 s`);
      const stats = await page.evaluate(() => window.__cam.lookout.stats);
      console.log('       a look takes ' + stats.page.toFixed(2) + ' ms of the page and ' + stats.worker.toFixed(0) + ' ms of the worker');
      check('a look takes the page less than 5 ms', stats.page < 5, JSON.stringify(stats));
      const still = async (what) => {
        await page.waitForTimeout(900); // a look that was on its way may still end
        const n = await looks(page);
        await page.waitForTimeout(2500);
        check('no looks ' + what, (await looks(page)) === n, `${(await looks(page)) - n}`);
      };
      await page.locator('#gal').tap();
      await still('behind the gallery');
      await page.locator('#galclose').tap();
      await setMode(page, 'video');
      await still('in Video mode');
      await setMode(page, 'photo');
      await page.locator('#flip').tap();
      await page.waitForFunction(() => window.__cam.camera.front && window.__cam.camera.live && !window.__cam.camera.opening, null, { timeout: 15000 });
      await still('with the front camera');
      check('no errors', page.errors.length === 0, page.errors.join(' | '));
      await page.context().close();
    }

    if (part('old')) {
      console.log('T163 older iPhones, and a reader that does not load at first');
      const page = await open(browser, {
        init: () => {
          delete window.VideoFrame; // iOS 16.3 and before
          const Real = window.Worker;
          window.__readers = 0;
          window.Worker = function (url, o) {
            const reader = /qr-worker/.test(String(url));
            return new Real(reader && window.__readers++ === 0 ? '/app/assets/gone.js' : url, o);
          };
        },
      });
      await show(page, 'https://example.com/hello');
      check('the code is still read', await banner(page, 'example.com/hello', 20000), await bannerText(page));
      const s = await page.evaluate(() => ({ readers: window.__readers, direct: window.__cam.lookout.direct, page: window.__cam.lookout.stats.page }));
      check('by the second reader, from pixels the page has copied', s.readers === 2 && !s.direct, JSON.stringify(s));
      await page.context().close();
    }

    if (part('night')) {
      console.log('T164 Night is offered in the dark');
      const page = await open(browser);
      const dim = (v) => page.evaluate((v) => (window.__mock.dim = v), v);
      await page.waitForTimeout(3500);
      check('nothing is offered in good light', !(await page.locator('#offer').isVisible()));
      await dim(0.2);
      check('offered when it stays dark', await offered(page, true, 8000));
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(OUT, 't16-night.png') });
      const box = await page.locator('#offer').boundingBox();
      check('large enough to tap', box.height >= 44 && box.width >= 60, JSON.stringify(box));
      await ctl(page, 'filter').tap();
      check('gives way to an open tray', !(await page.locator('#offer').isVisible()));
      await ctl(page, 'filter').tap();
      await dim(1);
      check('goes when it gets bright', await offered(page, false, 6000));
      await page.context().close();

      const next = await open(browser);
      await next.evaluate(() => (window.__mock.dim = 0.2));
      await ctl(next, 'flash').tap(); // auto
      await next.waitForTimeout(5000);
      check('not with the flash on', !(await next.locator('#offer').isVisible()));
      await ctl(next, 'flash').tap(); // on
      await ctl(next, 'flash').tap(); // off
      check('but without it', await offered(next, true, 8000));
      await next.locator('#offer').tap();
      await next.waitForFunction(() => window.__cam.state.mode === 'night' && window.__cam.camera.live, null, { timeout: 15000 }).catch(() => {});
      check('a tap changes to Night', (await next.evaluate(() => window.__cam.state.mode)) === 'night' && !(await next.locator('#offer').isVisible()));
      await next.waitForTimeout(600);
      await setMode(next, 'photo');
      await next.waitForTimeout(5000);
      check('and it does not nag after that', !(await next.locator('#offer').isVisible()));
      check('no errors', next.errors.length === 0, next.errors.join(' | '));
      await next.context().close();
    }
  } finally {
    await browser.close();
    stopServer();
  }
}
const r = summary();
console.log('\n' + r.passes + ' passed, ' + r.failures + ' failed');
process.exit(r.failures ? 1 : 0);
