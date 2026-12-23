// Group 9: offline use (service worker) and switching to a new build.
//   node test/t9.mjs          all; it builds the tree anew and puts it back at the end
//   node test/t9.mjs moment   only: when may an update load the page again? (builds nothing)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { startServer, stopServer, launch, open, ready, count, waitCount, waitIdle, records, setMode, shutter, check, summary, BASE, REPO } from './h.mjs';
const build = () => execFileSync('node', ['build.mjs'], { cwd: REPO, stdio: 'pipe' });
const rev = () => JSON.parse(fs.readFileSync(REPO + '/version.json', 'utf8')).rev;
const css = REPO + '/src/app.css';
const cssOriginal = fs.readFileSync(css, 'utf8');
const htmlOriginal = fs.readFileSync(REPO + '/index.html'); // put back at the end, so the tree is left exactly as found
const revA = rev();
await startServer();
const browser = await launch();
setTimeout(() => browser.close(), 8 * 60000).unref(); // a page that hangs: every call to it then fails, and the tree is put back below
const offline = (page) => page.evaluate(() => window.__cam.app.offlineStatus());
const hits = async () => (await fetch(new URL('/hits', BASE))).json(); // what the server was asked for since the last look
const NEW = 'feedfacecafe'; // the build that the site says is current
/** A made-up service worker: with the real one there is no getting in between the steps of an update. */
const madeUp = () => {
  const sw = new EventTarget();
  const reg = new EventTarget();
  const made = (window.__sw = { reg, asked: 0, slow: 0 });
  made.worker = (rev) => ({
    state: 'installed',
    postMessage(m, ports) {
      if (m.type === 'status') ports[0].postMessage({ rev: rev || document.body.dataset.rev, core: true, extra: 3, extraTotal: 3 });
      if (m.type !== 'activate') return;
      made.asked++;
      setTimeout(() => { sw.controller = this; reg.waiting = null; sw.dispatchEvent(new Event('controllerchange')); }, made.slow);
    },
  });
  sw.controller = made.worker();
  sw.ready = Promise.resolve(reg);
  sw.register = sw.getRegistration = async () => reg;
  reg.update = async () => {};
  reg.unregister = async () => true;
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, get: () => sw });
};

async function moment() {
  console.log('T56 an update waits for what is being captured');
  const start = async (o) => {
    const page = await open(browser, o);
    await page.route('**/version.json*', (r) => r.fulfill({ json: { version: '9', rev: NEW } }));
    return page;
  };
  /** The new build is there and waits, and this page is marked, to see when it goes. */
  const offer = (page) => page.evaluate(async (rev) => {
    window.__mine = true;
    if (window.__sw) window.__sw.reg.waiting = window.__sw.worker(rev);
    await window.__cam.checkForUpdate();
  }, NEW);
  const now = (page) => page.evaluate(() => ({ here: !!window.__mine, runs: window.__cam.session ? window.__cam.session.kind : '', asked: window.__sw && window.__sw.asked, button: document.getElementById('update').textContent })).catch((e) => ({ gone: e.message }));
  const click = (page, ...ids) => page.evaluate((ids) => ids.forEach((id) => document.getElementById(id).click()), ids);
  const goes = async (page, act) => {
    const gone = page.waitForNavigation({ timeout: 12000 }).then(() => true, () => false);
    await act();
    const r = await gone;
    await ready(page);
    return r;
  };

  let page = await start({ init: madeUp });
  await setMode(page, 'lapse');
  await offer(page);
  await click(page, 'update', 'shutter'); // the shutter right after it. A time-lapse is only in memory until it is finished
  await page.waitForTimeout(2500);
  let s = await now(page);
  check('a time-lapse started after the tap goes on: no reload, and the old build stays in charge', s.here && s.runs === 'lapse' && s.asked === 0, JSON.stringify(s));
  let gone = await goes(page, () => click(page, 'shutter'));
  check('the update follows once it is stored', gone && (await count(page)) === 1 && (await records(page))[0].mode === 'lapse', gone + ' ' + (await count(page)));

  await offer(page);
  await page.evaluate(() => { window.__sw.slow = 600; });
  await click(page, 'update');
  await page.waitForFunction(() => window.__sw.asked === 1, null, { timeout: 5000 }).catch(() => {});
  await click(page, 'shutter');
  await page.waitForTimeout(2500);
  s = await now(page);
  check('so does one that is started while the new build takes over', s.here && s.runs === 'lapse' && s.asked === 1, JSON.stringify(s));
  await page.evaluate(() => { const real = performance.now.bind(performance); performance.now = () => real() + 60000; }); // time passes
  await page.waitForTimeout(500);
  s = await now(page);
  check('nobody waits for ever: the button comes back, the time-lapse is not touched', s.here && s.runs === 'lapse' && /^Update ready/.test(s.button), JSON.stringify(s));
  await click(page, 'shutter');
  await waitCount(page, 2).catch(() => {});
  await waitIdle(page);
  // As in a tab whose build another tab has replaced.
  gone = await goes(page, () => click(page, 'update'));
  check('with the new build in charge already, a tap only loads the page again', gone && (await count(page)) === 2, gone + ' ' + JSON.stringify(await now(page)));
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await page.context().close();

  // A slow line: the new build is still being downloaded when the wait for it ends.
  page = await start({ init: madeUp });
  await page.evaluate(() => {
    window.__mine = true;
    window.__sw.reg.installing = new EventTarget();
    const real = window.setTimeout;
    window.setTimeout = (f, ms, ...a) => real(f, ms === 20000 ? 300 : ms, ...a);
    return window.__cam.checkForUpdate();
  });
  await click(page, 'update');
  const told = await page.waitForFunction(() => !document.getElementById('toast').hidden && /still downloading/.test(document.getElementById('toast').textContent), null, { timeout: 5000 }).then(() => true, () => false);
  s = await now(page);
  check('on a slow line it says that the download goes on, and the button comes back', told && s.here && s.asked === 0 && /^Update ready/.test(s.button), JSON.stringify([told, s]));
  await page.evaluate(() => { window.__sw.reg.installing = null; });
  await offer(page);
  gone = await goes(page, () => click(page, 'update'));
  check('once it is there, the next tap loads it', gone, JSON.stringify(await now(page)));
  await page.context().close();

  page = await start(); // no service worker at all
  await page.evaluate(() => window.__cam.app.set('timer', 3));
  await offer(page);
  gone = await goes(page, () => click(page, 'update', 'shutter'));
  check('the self-timer runs out and its photo is stored before the page goes', gone && /[?]v=/.test(page.url()) && (await count(page)) === 1, gone + ' ' + (await count(page)) + ' ' + page.url());
  await page.context().close();
}
const finish = () => {
  const r = summary();
  console.log(`\n${r.passes} passed, ${r.failures} failed`);
  process.exit(r.failures ? 1 : 0);
};
if (process.argv[2] === 'moment') {
  await moment().catch((e) => check('ran to the end', false, e.stack));
  await browser.close(); stopServer();
  finish();
}
try {
  await moment();
  let page = await open(browser, { serviceWorkers: 'allow' });
  const ctx = page.context();
  const failed = [];
  page.on('requestfailed', (r) => failed.push(r.url()));

  console.log('T52 first visit stores the app on the device');
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__cam.app.offlineStatus().then((s) => s && s.core && s.extra === s.extraTotal), null, { timeout: 40000 });
  let st = await offline(page);
  check('everything needed is stored (page, scripts, styles, portrait engine)', st.core && st.extra === 3 && st.rev === revA, JSON.stringify(st));
  check('user is told once', await page.evaluate(() => /offline/i.test(document.getElementById('toast').textContent)));
  const names = await page.evaluate(() => caches.keys());
  check('one cache, named after the build', names.length === 1 && names[0] === 'camera-' + revA, names.join(','));
  const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys())[0])).keys()).map((r) => new URL(r.url).pathname.replace('/app/', '')));
  const shipped = 1 + fs.readdirSync(REPO + '/assets').length + 3; // the page, every bundled file, the engine and its two models
  check('only the app\'s own files are stored', cached.every((p) => /^(index\.html|assets\/[\w.-]+\.(js|css|png|webmanifest)|vendor\/[\w/.-]+\.(wasm|tflite|bin))$/.test(p)) && cached.length === shipped, cached.length + ' of ' + shipped + ': ' + cached.join(' '));

  console.log('T53 no connection at all');
  await ctx.setOffline(true);
  failed.length = 0;
  await page.reload();
  await ready(page);
  check('app starts offline and the camera runs', await page.evaluate(() => window.__cam.camera.live && document.body.dataset.rev.length > 0));
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  check('photo taken and stored offline', (await records(page))[0].type === 'image');
  await page.evaluate(async () => { const img = new Image(); img.src = await new Promise((res) => { const c = document.createElement('canvas'); c.width = c.height = 8; res(c.toDataURL()); }); });
  await setMode(page, 'portrait');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 25000 });
  check('Portrait engine loads offline (and passes its checksum)', !(await page.evaluate(() => /could not load/.test(document.getElementById('hint').textContent))));
  await setMode(page, 'slomo');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 15000 }); await page.waitForTimeout(1200);
  await shutter(page); await waitCount(page, 2, 15000); await waitIdle(page, 15000);
  check('slo-mo (lazily loaded encoder code) works offline', (await records(page))[0].mode === 'slomo');
  await setMode(page, 'photo');
  const versionOffline = await page.evaluate(() => fetch('version.json?t=1').then(() => 'answered', () => 'failed'));
  check('the update check is never answered from storage', versionOffline === 'failed');
  const otherOffline = await page.evaluate(() => fetch('src/checksums.js').then(() => 'answered', () => 'failed'));
  check('files that are not part of the app are not served from storage', otherOffline === 'failed');
  await page.goto(page.url().split('?')[0] + '?v=whatever');
  await ready(page);
  check('starts offline from an address with a version tag too', await page.evaluate(() => window.__cam.camera.live));
  check('captures are still there', (await count(page)) === 2);
  check('nothing the app needed was missing offline', failed.filter((u) => !/version\.json|checksums\.js/.test(u)).length === 0, failed.join(' '));

  console.log('T54 update tapped while offline');
  await page.evaluate(() => { window.__fakeUpdate = true; });
  await ctx.setOffline(false);

  console.log('T55 a new build is published');
  const model = 'vendor/models/selfie_segmentation.tflite';
  await page.evaluate(async (model) => (await caches.open((await caches.keys())[0])).put(new URL(model, location.href).href, new Response(new Uint8Array(1000))), model); // the stored copy was damaged
  await hits();
  fs.writeFileSync(css, cssOriginal + '\n/* test build marker */\n');
  build();
  const revB = rev();
  check('the new build has a different revision', revB !== revA, revA + ' -> ' + revB);
  await page.evaluate(() => window.__cam.checkForUpdate());
  await page.waitForFunction(() => !document.getElementById('update').hidden, null, { timeout: 8000 });
  check('the running app notices and offers the update', true);
  check('it keeps running the old build until asked', (await page.evaluate(() => document.body.dataset.rev)) === revA);
  await ctx.setOffline(true);
  await page.locator('#update').tap();
  await page.waitForTimeout(600);
  check('offline: says so and stays put', /offline/i.test(await page.locator('#toast').textContent()) && (await page.evaluate(() => document.body.dataset.rev)) === revA);
  await ctx.setOffline(false);
  await Promise.all([page.waitForNavigation({ timeout: 40000 }), page.locator('#update').tap()]);
  await ready(page);
  check('after tapping, the app is running the new build', (await page.evaluate(() => document.body.dataset.rev)) === revB, await page.evaluate(() => document.body.dataset.rev));
  await page.waitForFunction(() => window.__cam.app.offlineStatus().then((s) => s && s.core), null, { timeout: 20000 });
  st = await offline(page);
  check('the new build is the one stored for offline use', st.rev === revB && st.core, JSON.stringify(st));
  check('the old copy was removed', (await page.evaluate(() => caches.keys())).join(',') === 'camera-' + revB);
  await page.waitForFunction(() => window.__cam.app.offlineStatus().then((s) => s && s.extra === s.extraTotal), null, { timeout: 20000 });
  const asked = await hits();
  const large = asked.filter((h) => h.path.includes('/vendor/')).map((h) => h.path.split('/').pop());
  console.log('  the update took ' + Math.round(asked.reduce((n, h) => n + h.bytes, 0) / 1024) + ' KB from the site');
  check('the unchanged engine and models are not downloaded again', large.every((f) => model.endsWith('/' + f)), large.join(' '));
  const size = await page.evaluate(async (model) => (await (await caches.match(new URL(model, location.href).href)).blob()).size, model);
  check('but a damaged file is, once', large.filter((f) => f.endsWith('.tflite')).length === 1 && size === fs.statSync(REPO + '/' + model).size, large.join(' ') + ' ' + size);
  check('the update prompt is gone', await page.evaluate(() => document.getElementById('update').hidden));
  check('captures survived the update', (await count(page)) === 2);
  await ctx.setOffline(true);
  await page.reload(); await ready(page);
  check('and the new build starts offline', (await page.evaluate(() => document.body.dataset.rev)) === revB && (await page.evaluate(() => window.__cam.camera.live)));
  await ctx.setOffline(false);
  check('no console errors', page.errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)).length === 0, page.errors.join(' | '));
  check('no CSP violations', (await page.evaluate(() => window.__csp.length)) === 0, await page.evaluate(() => window.__csp.join(' | ')));
} finally {
  fs.writeFileSync(css, cssOriginal);
  build();
  if (rev() === revA) fs.writeFileSync(REPO + '/index.html', htmlOriginal);
  // If not, phones would get something else than what is in src/. The right build is in the tree now and has to be committed.
  check('the build that was here belongs to src/ (npm run build)', rev() === revA, revA + ', but src/ gives ' + rev());
  await browser.close(); stopServer();
}
console.log('  restored build: ' + (rev() === revA ? 'same revision as before' : 'REVISION CHANGED ' + rev()));
finish();
