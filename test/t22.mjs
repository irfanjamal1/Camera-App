// Group 22: settings sheet (complete at once, drawn once, slow parts later), names and states for assistive technology,
// touch areas, Home Screen icon and manifest, health numbers in the diagnostics.   node t22.mjs [settings] [bar] [home]
import fs from 'node:fs';
import { startServer, stopServer, launch, open, waitCount, waitIdle, setMode, shutter, ctl, check, summary, BASE, OUT, REPO } from './h.mjs';
const wanted = process.argv.slice(2);
const part = (name) => !wanted.length || wanted.includes(name);
await startServer();
const browser = await launch();

/** Runs in the page: opens the sheet and says what is in it before anybody else gets a turn. */
const openNow = (times) => {
  for (let i = 0; i < times; i++) document.querySelector('.ctl[data-id="settings"]').click();
  const rows = [...document.querySelectorAll('#setbody .row')];
  const row = (label) => rows.find((r) => r.textContent.startsWith(label));
  return {
    titles: [...document.querySelectorAll('#setbody h3')].map((n) => n.textContent),
    rows: rows.length,
    open: !document.getElementById('settings').hidden,
    lenses: document.querySelectorAll('#setbody select option').length,
    items: row('In temporary gallery')?.lastChild.textContent,
    offline: row('Works offline')?.lastChild.textContent,
    copy: row('Device and camera details')?.querySelector('button').disabled,
  };
};
const TITLES = 'Camera|Photo|Video|Time-lapse and slo-mo|Storage and privacy|Diagnostics';
const titles = (page) => page.evaluate(() => [...document.querySelectorAll('#setbody h3')].map((n) => n.textContent).join('|'));
/** Does a tap `off` pixels above and below the middle of the control still reach it? */
const reach = (page, selector, off = 21) =>
  page.evaluate(([selector, off]) => {
    const n = document.querySelector(selector);
    if (n.closest('.setbody')) n.scrollIntoView({ block: 'center' });
    const b = n.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    return { h: Math.round(b.height), hit: [-off, off].every((d) => n.contains(document.elementFromPoint(x, y + d))) };
  }, [selector, off]);

try {
  if (part('settings')) {
    console.log('T80 settings: there at once, drawn once');
    const page = await open(browser, {
      init: () => {
        const list = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
        navigator.mediaDevices.enumerateDevices = () => (window.__slow ? new Promise((r) => setTimeout(() => r(list()), 1200)) : list());
        const estimate = navigator.storage.estimate.bind(navigator.storage);
        navigator.storage.estimate = () => (window.__slow ? new Promise(() => {}) : estimate());
      },
    });
    await shutter(page); await waitCount(page, 1); await waitIdle(page);
    await page.evaluate(() => { window.__slow = true; }); // the lens list takes 1.2 s, the storage estimate never comes
    const first = await page.evaluate(openNow, 2);
    check('the sheet is complete in the same moment as the tap', first.open && first.titles.length >= 6 && first.rows > 14, JSON.stringify(first));
    check('what is not known yet says so', /Counting/.test(first.items) && /Checking/.test(first.offline) && first.copy, JSON.stringify(first));
    await page.waitForFunction(() => document.querySelectorAll('#setbody select option').length === 5, null, { timeout: 5000 });
    check('the lens list follows when the phone has answered', true);
    await page.waitForSelector('.diag', { timeout: 8000 });
    check('opened twice in one moment, every section is there once', (await titles(page)) === TITLES, await titles(page));
    const row = (label) => page.locator('#setbody .row', { hasText: label });
    check('storage that does not answer holds nothing up', /^1 item$/.test(await row('In temporary gallery').locator('.sub').textContent()) && /storage: n\/a/.test(await page.locator('.diag').textContent()), await row('In temporary gallery').textContent());
    await page.screenshot({ path: OUT + '/shot-settings-open.png' });
    check('Copy works once there is something to copy', await row('Device and camera details').locator('button').isEnabled());

    // closed before the answers are there, then opened again
    await page.evaluate(() => document.getElementById('setclose').click());
    const again = await page.evaluate(openNow, 1);
    check('the second time the lenses are there at once', again.lenses === 5, JSON.stringify(again));
    await page.evaluate(() => document.getElementById('setclose').click());
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__slow = false; });
    await page.evaluate(openNow, 1);
    await page.waitForSelector('.diag', { timeout: 8000 });
    await page.waitForTimeout(1500); // answers for the sheet that was closed would arrive now
    check('answers for a closed sheet do not end up in the next one', (await titles(page)) === TITLES && (await page.locator('.diag').count()) === 1, await titles(page));

    const max = page.getByRole('radio', { name: 'Max', exact: true });
    check('a segmented row is one choice out of several', (await page.getByRole('radiogroup', { name: 'JPEG quality' }).getByRole('radio').count()) === 3 && (await page.getByRole('radio', { name: 'High', checked: true }).count()) === 1);
    await page.getByRole('radio', { name: 'High', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    check('arrow keys move the choice', (await max.getAttribute('aria-checked')) === 'true' && (await page.evaluate(() => window.__cam.state.jpegQ === 0.98 && document.activeElement.textContent === 'Max')));
    check('one tab stop per row', (await page.getByRole('radiogroup', { name: 'JPEG quality' }).locator('[tabindex="0"]').count()) === 1);
    for (const [what, selector] of [['switch', '.switch'], ['segment', '.seg button'], ['button', '#setbody .pill']]) {
      const r = await reach(page, selector);
      check(what + ': ' + r.h + ' px high, takes taps over 44 px', r.hit, JSON.stringify(r));
    }

    await page.evaluate(() => { document.querySelector('#setbody h3').marked = true; });
    await row('Auto-delete').getByRole('button').tap();
    await page.locator('#dialogyes').tap();
    await page.waitForFunction(() => /^0 items/.test([...document.querySelectorAll('#setbody .row')].find((r) => r.textContent.startsWith('In temporary gallery')).lastChild.textContent), null, { timeout: 5000 });
    check('"Delete all" updates the number, the sheet stays where it is', await page.evaluate(() => document.querySelector('#setbody h3').marked === true));
    await page.locator('#setclose').tap();
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  }

  if (part('bar')) {
    console.log('T81 controls say what they are and how they are set');
    const page = await open(browser);
    const name = (id) => ctl(page, id).getAttribute('aria-label');
    check('flash says its setting', (await name('flash')) === 'Flash, Off', await name('flash'));
    await ctl(page, 'flash').focus();
    await page.keyboard.press('Enter');
    check('after a tap it says the new one and keeps the focus', (await name('flash')) === 'Flash, Auto' && (await page.evaluate(() => document.activeElement.dataset.id)) === 'flash', await name('flash'));
    await ctl(page, 'timer').tap();
    check('self-timer in words', (await name('timer')) === 'Self-timer, 3 seconds', await name('timer'));
    for (let i = 0; i < 3; i++) await ctl(page, 'timer').tap(); // off again
    check('filter button says that it opens something', (await ctl(page, 'filter').getAttribute('aria-expanded')) === 'false' && (await name('filter')) === 'Filter, none', await name('filter'));
    await ctl(page, 'filter').tap();
    const chosen = () => page.locator('.chip[aria-pressed="true"]').allTextContents();
    check('open tray: said on the button, chosen filter marked', (await ctl(page, 'filter').getAttribute('aria-expanded')) === 'true' && (await chosen()).length === 1);
    for (const [what, selector] of [['toolbar button', '.ctl[data-id="flash"]'], ['filter', '.chip'], ['lens button', '.zchip'], ['mode', '.mode.on']]) {
      const r = await reach(page, selector);
      check(what + ': ' + r.h + ' px high, takes taps over 44 px', r.hit, JSON.stringify(r));
    }
    check('the filters do not scroll up and down', await page.evaluate(() => { const c = document.querySelector('.chips'); const t = document.getElementById('top'); return c.scrollHeight <= c.clientHeight && t.scrollHeight <= t.clientHeight; }));
    await page.screenshot({ path: OUT + '/shot-tray.png' });
    const other = await page.locator('.chip').nth(2).textContent();
    await page.locator('.chip').nth(2).tap();
    check('another filter: marked in the tray, named on the button', (await chosen()).join() === other && (await name('filter')) === 'Filter, ' + other, await name('filter'));
    await page.locator('.chip').first().tap();
    await ctl(page, 'filter').tap();
    check('closed tray: said on the button', (await ctl(page, 'filter').getAttribute('aria-expanded')) === 'false');
    await ctl(page, 'ev').tap();
    await page.locator('#tray input').focus();
    await page.keyboard.press('ArrowRight');
    check('exposure slider has a readable value', (await page.locator('#tray input').getAttribute('aria-valuetext')) === '+0.1', await page.locator('#tray input').getAttribute('aria-valuetext'));
    await page.locator('#tray .chip').tap();
    await ctl(page, 'ev').tap();
    await page.locator('.zchip', { hasText: '2' }).focus();
    await page.keyboard.press('Enter');
    check('lens button is marked and keeps the focus', (await page.locator('.zchip[aria-pressed="true"]').getAttribute('aria-label')) === 'Zoom 2x' && (await page.evaluate(() => document.activeElement.className)) === 'zchip on');
    await page.keyboard.press('Enter');
    check('zoom slider has a readable value', (await page.locator('#zoom input').getAttribute('aria-valuetext')) === '2\u00d7', await page.locator('#zoom input').getAttribute('aria-valuetext'));
    await shutter(page); await waitCount(page, 1); await waitIdle(page);
    await page.waitForFunction(() => window.__cam.app.stalls.last.length === 1, null, { timeout: 5000 });
    await setMode(page, 'video');
    check('the mode is marked', (await page.locator('.mode[aria-pressed="true"]').evaluateAll((l) => l.map((n) => n.dataset.mode).join())) === 'video');
    check('light is an on/off switch', (await name('torch')) === 'Light' && (await ctl(page, 'torch').getAttribute('aria-pressed')) === 'false');
    await ctl(page, 'torch').tap();
    await page.waitForFunction(() => document.querySelector('.ctl[data-id="torch"]').getAttribute('aria-pressed') === 'true', null, { timeout: 4000 });
    await ctl(page, 'torch').tap();
    await shutter(page);
    await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
    check('while recording the shutter is called Stop', (await page.locator('#shutter').getAttribute('aria-label')) === 'Stop');
    await page.waitForTimeout(1200);
    await shutter(page); await waitCount(page, 2); await waitIdle(page);
    check('and Shutter afterwards', (await page.locator('#shutter').getAttribute('aria-label')) === 'Shutter');

    console.log('T82 health numbers in the diagnostics');
    await ctl(page, 'settings').tap();
    const text = await page.locator('.diag').textContent();
    const line = (start) => text.split('\n').find((l) => l.startsWith(start)) || '';
    check('graphics', /^graphics: webgl[12] .+ maxTexture=\d{4,}$/.test(line('graphics')), line('graphics'));
    check('encoders', /h264=(true|false) h264-4k=(true|false) hevc=(true|false) hevc-4k=(true|false)$/.test(line('encoders')), line('encoders'));
    check('pictures per second in the viewfinder', Number((line('viewfinder').match(/: ([\d.]+) new/) || [])[1]) > 3, line('viewfinder'));
    check('longest stall, per capture', /: photo \d+, video \d+/.test(line('longest stall')), line('longest stall'));
    await page.locator('.diag').scrollIntoViewIfNeeded();
    await page.screenshot({ path: OUT + '/shot-diagnostics.png' });
    console.log('     ' + ['graphics', 'encoders', 'viewfinder', 'longest stall'].map(line).join('\n     '));
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  }

  if (part('home')) {
    console.log('T83 Home Screen icon, favicon and manifest');
    const page = await open(browser, { viewport: { width: 1440, height: 900 }, dpr: 1, desktop: true, init: () => { window.__mock.portrait = false; } });
    const caption = await page.evaluate(() => getComputedStyle(document.querySelector('.ctl[data-id="flash"]'), '::before').content);
    check('wide screens: the caption stays the plain name', caption === '"Flash"', caption);
    await page.screenshot({ path: OUT + '/shot-wide.png' });
    const links = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('link:not([rel="stylesheet"])')].map((l) => [l.rel, l.getAttribute('href')])));
    check('relative addresses only (the site lives in a subfolder)', Object.keys(links).join() === 'icon,apple-touch-icon,manifest' && Object.values(links).every((h) => /^assets\/[\w.-]+$/.test(h)), JSON.stringify(links));
    const cdp = await page.context().newCDPSession(page);
    const m = await cdp.send('Page.getAppManifest');
    const json = JSON.parse(m.data || '{}');
    check('the browser accepts the manifest', m.errors.length === 0 && json.display === 'standalone' && json.name === 'Camera', JSON.stringify(m.errors) + m.url);
    const from = (p) => new URL(p, m.url).href;
    check('it starts the app, not a file in assets/', from(json.start_url) === BASE + '/app/' && from(json.scope) === BASE + '/app/', from(json.start_url));
    const pictures = [[from(json.icons[0].src), 192], [from(json.icons[1].src), 512], [BASE + '/app/' + links['apple-touch-icon'], 180], [BASE + '/app/' + links.icon, 192]];
    const got = await page.evaluate(async (list) => {
      const out = [];
      for (const [src, size] of list) {
        const i = new Image();
        i.src = src;
        await i.decode();
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(i, 0, 0);
        out.push([i.naturalWidth, i.naturalHeight, x.getImageData(0, 0, 1, 1).data[3], x.getImageData(size - 1, size - 1, 1, 1).data[3]].join());
      }
      return out;
    }, pictures);
    check('icons have the stated sizes and no transparent corners', got.join(' ') === '192,192,255,255 512,512,255,255 180,180,255,255 192,192,255,255', got.join(' '));
    const sw = fs.readFileSync(REPO + '/sw.js', 'utf8');
    const files = [m.url, ...pictures.map((p) => p[0])].map((u) => u.replace(BASE + '/app/', ''));
    check('all of them are kept for offline use', files.every((f) => sw.includes('"' + f + '"')), files.join(' '));
    check('the security policy lets nothing else through', (await page.evaluate(() => window.__csp.length)) === 0 && /default-src 'none'.*manifest-src 'self'/.test(await page.evaluate(() => document.querySelector('meta[http-equiv]').content)), await page.evaluate(() => window.__csp.join(' | ')));
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  }
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
