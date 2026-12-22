// Group 10: the wide-screen layout (desktop, laptop), and that phones do not get it.
import { startServer, stopServer, launch, open, waitCount, waitIdle, setMode, shutter, ctl, check, summary } from './h.mjs';
await startServer();
const browser = await launch();
const landscape = () => { window.__mock.portrait = false; };
const rects = (page, ids) =>
  page.evaluate((ids) => Object.fromEntries(ids.map((id) => {
    const b = document.getElementById(id).getBoundingClientRect();
    return [id, { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }];
  })), ids);
try {
  for (const [width, height] of [[900, 620], [1024, 768], [1440, 900], [2560, 1080]]) {
    console.log(`T27 desktop layout ${width}x${height}`);
    const page = await open(browser, { viewport: { width, height }, dpr: 1, desktop: true, init: landscape });
    const g = await rects(page, ['top', 'modes', 'finder', 'zoom', 'bar', 'gal', 'shutter', 'flip']);
    const f = g.finder;
    check('modes | picture | shutter dock, side by side', g.modes.r <= f.l && f.r <= g.bar.l, JSON.stringify(g));
    check('toolbar above the picture, zoom below it', g.top.b <= f.t + 1 && f.b <= g.zoom.t + 1, JSON.stringify(g));
    check('everything is on screen', Object.values(g).every((b) => b.l >= 0 && b.t >= 0 && b.r <= width && b.b <= height), JSON.stringify(g));
    check('picture is 4:3 and centred', Math.abs(f.w / f.h - 4 / 3) < 0.02 && Math.abs((f.l + f.r) / 2 - width / 2) < 2, JSON.stringify(f));
    check('every mode is visible without scrolling', await page.evaluate(() => { const m = document.getElementById('modes'); return m.scrollHeight <= m.clientHeight + 1 && m.querySelectorAll('.mode svg').length === m.children.length; }));
    check('gallery, shutter and flip do not overlap', g.gal.b <= g.shutter.t && g.shutter.b <= g.flip.t);
    if (width === 1440) {
      const chips = () => page.evaluate(() => { const b = document.querySelector('.zoomchips').getBoundingClientRect(); return b.left + ',' + b.top; });
      const before = await chips();
      await page.locator('.zchip.on').click();
      check('zoom slider opens beside the lens buttons and moves nothing', (await page.locator('#zoom input').isVisible()) && (await chips()) === before && JSON.stringify((await rects(page, ['finder'])).finder) === JSON.stringify(f));
      await shutter(page); await waitCount(page, 1); await waitIdle(page);
      await page.locator('#gal').click();
      await page.locator('#galgrid .tile').first().click();
      await page.waitForFunction(() => { const i = document.querySelector('#viewstage img'); return i && i.naturalWidth > 0; });
      await page.waitForTimeout(600);
      const v = await page.evaluate(() => {
        const i = document.querySelector('#viewstage img').getBoundingClientRect();
        const s = document.getElementById('viewstage').getBoundingClientRect();
        return { ar: i.width / i.height, fits: i.top >= s.top - 1 && i.bottom <= s.bottom + 1, prev: document.getElementById('viewprev').getBoundingClientRect().right <= i.left, next: document.getElementById('viewnext').getBoundingClientRect().left >= i.right };
      });
      check('viewer shows the whole photo, arrows on either side', v.fits && Math.abs(v.ar - 4 / 3) < 0.02 && v.prev && v.next, JSON.stringify(v));
      await page.locator('#viewback').click();
      await page.locator('#galclose').click();
      await ctl(page, 'settings').click();
      await page.waitForFunction(() => document.querySelector('.diag'));
      check('settings is a centred panel', (await page.evaluate(() => document.getElementById('setbody').getBoundingClientRect().width)) === 720);
      await page.locator('#setclose').click();
      await setMode(page, 'video');
      await shutter(page);
      await page.waitForFunction(() => !!window.__cam.session);
      const r = await rects(page, ['still', 'shutter', 'bar']);
      check('photo-while-recording button sits inside the dock, below the shutter', r.still.t >= r.shutter.b && r.still.b <= r.bar.b && r.still.l >= r.bar.l && r.still.r <= r.bar.r, JSON.stringify(r));
      await page.waitForTimeout(600);
      await shutter(page); await waitIdle(page);
    }
    check('no console errors', page.errors.length === 0, page.errors.join(' | '));
    await page.context().close();
  }

  console.log('T28 phones keep their layout');
  for (const [width, height] of [[390, 844], [844, 390], [956, 440]]) {
    const page = await open(browser, { viewport: { width, height }, init: width > height ? landscape : undefined });
    const p = await page.evaluate(() => ({ panel: getComputedStyle(document.getElementById('panel')).display, icon: getComputedStyle(document.querySelector('.mode svg')).display, dir: getComputedStyle(document.getElementById('modes')).flexDirection }));
    check(`${width}x${height}: phone layout, no mode icons`, p.panel === 'flex' && p.icon === 'none' && p.dir === 'row', JSON.stringify(p));
    await shutter(page); await waitCount(page, 1); await waitIdle(page);
    await page.locator('#gal').tap();
    await page.locator('#galgrid .tile').first().tap();
    await page.waitForFunction(() => { const i = document.querySelector('#viewstage img'); return i && i.naturalWidth > 0; });
    await page.waitForTimeout(600);
    const v = await page.evaluate(() => {
      const el = document.querySelector('#viewstage img');
      const i = el.getBoundingClientRect();
      const s = document.getElementById('viewstage').getBoundingClientRect();
      return { ar: i.width / i.height, want: el.naturalWidth / el.naturalHeight, fits: i.top >= s.top - 1 && i.bottom <= s.bottom + 1 && i.left >= s.left - 1 && i.right <= s.right + 1 };
    });
    check(`${width}x${height}: viewer shows the whole photo`, v.fits && Math.abs(v.ar - v.want) < 0.02, JSON.stringify(v));
    await page.context().close();
  }
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
