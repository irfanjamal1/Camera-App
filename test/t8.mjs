// Group 8: the capture pipeline must never wait for storage or for developing.
// Includes the exact condition behind the reported hang (an older copy of the app holding the database).
import { startServer, stopServer, launch, BASE, MOCK } from './lib.mjs';
import { open, ready, count, waitCount, waitIdle, records, clearStore, videoProbe, setMode, shutter, ctl, check, summary, NOISE } from './h.mjs';
await startServer();
const browser = await launch();
const status = (page) => page.evaluate(() => window.__cam.store.status());
const newCtx = () => browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
async function appPage(ctx, init) {
  const page = await ctx.newPage();
  page.errors = [];
  page.cam = [];
  page.on('console', (m) => {
    const t = m.text();
    if (t.includes('[cam]')) page.cam.push(t);
    if ((m.type() === 'error' || m.type() === 'warning') && !NOISE.test(t)) page.errors.push('[' + m.type() + '] ' + t);
  });
  page.on('pageerror', (e) => page.errors.push('[pageerror] ' + e.message));
  await page.addInitScript({ path: MOCK });
  if (init) await page.addInitScript(init);
  await page.goto(BASE + '/app/index.html');
  await ready(page);
  return page;
}
/** Milliseconds until fn() in the page becomes true (polling every animation frame). */
const until = (page, fn, ms = 10000) => page.evaluate(([src, ms]) => new Promise((res) => { const f = new Function('return (' + src + ')()'); const t0 = performance.now(); const tick = () => { let ok = false; try { ok = f(); } catch { ok = false; } if (ok) res(Math.round(performance.now() - t0)); else if (performance.now() - t0 > ms) res(-1); else requestAnimationFrame(tick); }; tick(); }), [fn.toString(), ms]);

try {
  // -------------------------------------------------------------------------------------------
  console.log('T44 the reported hang: an older copy of the app still open in another tab');
  let ctx = await newCtx();
  const oldTab = await ctx.newPage();
  await oldTab.goto(BASE + '/fx/qr.png');
  // What version 1 did: open its database and keep it open, with no "versionchange" handler.
  await oldTab.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('camera-app', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('media', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => { window.__db = r.result; res(); };
    r.onerror = () => rej(r.error);
  }));
  // What version 2 did in a second tab: ask for an upgrade, which can never start.
  const stuckTab = await ctx.newPage();
  await stuckTab.goto(BASE + '/fx/qr.png');
  await stuckTab.evaluate(() => { window.__req = indexedDB.open('camera-app', 2); window.__req.onblocked = () => { window.__blocked = true; }; });
  await stuckTab.waitForFunction(() => window.__blocked === true, null, { timeout: 5000 });

  let page = await appPage(ctx);
  await page.waitForTimeout(600);
  let st = await status(page);
  check('storage is on disk and opened quickly despite the stuck database', st.mode === 'disk' && st.openMs < 1500, JSON.stringify(st));
  let t = Date.now();
  await shutter(page);
  const freeAfter = await until(page, () => !window.__cam.busy);
  await waitCount(page, 1, 4000);
  check('photo: shutter free again almost at once', freeAfter >= 0 && freeAfter < 400, freeAfter + ' ms');
  check('photo: saved within a moment (it used to wait forever)', Date.now() - t < 4000, Date.now() - t + ' ms');
  await waitIdle(page, 8000);
  st = await status(page);
  check('photo: written to disk', st.mode === 'disk' && st.inMemory === 0 && st.lastWriteMs != null, JSON.stringify(st));
  await setMode(page, 'video');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1800);
  await shutter(page);
  const stopFree = await until(page, () => !window.__cam.session && document.getElementById('hud').hidden && document.getElementById('busy').hidden);
  check('video: controls free the instant stop is tapped, no "Saving" screen', stopFree >= 0 && stopFree < 300, stopFree + ' ms');
  await waitCount(page, 2, 8000); await waitIdle(page, 10000);
  let recs = await records(page);
  check('video: saved', recs[0].type === 'video' && recs[0].size > 5000, JSON.stringify(recs[0]));
  let v = await videoProbe(page, recs[0].id, []);
  check('video: plays', v.w > 0 && v.duration > 1, JSON.stringify(v));
  check('nothing was logged as an error', page.errors.length === 0, page.errors.join(' | '));
  await page.reload(); await ready(page); await page.waitForTimeout(500);
  check('both captures are still there after a relaunch (they are on disk)', (await count(page)) === 2);
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T45 the database never answers: carry on from memory, then use the disk when it wakes up');
  ctx = await newCtx();
  page = await appPage(ctx, () => {
    // "camera-roll" opens only when the test says so; everything else behaves normally.
    const realOpen = indexedDB.open.bind(indexedDB);
    window.__release = null;
    IDBFactory.prototype.open = function (name, version) {
      if (name !== 'camera-roll' || window.__storageOk) return version === undefined ? realOpen(name) : realOpen(name, version);
      const fake = { onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      const prev = window.__release;
      window.__release = () => {
        if (prev) prev();
        const r = realOpen(name);
        r.onupgradeneeded = () => { fake.result = r.result; fake.transaction = r.transaction; fake.onupgradeneeded && fake.onupgradeneeded(); };
        r.onsuccess = () => { fake.result = r.result; fake.onsuccess && fake.onsuccess(); };
        r.onerror = () => { fake.error = r.error; fake.onerror && fake.onerror(); };
      };
      return fake;
    };
  });
  t = Date.now();
  await shutter(page);
  const free2 = await until(page, () => !window.__cam.busy);
  check('shutter does not wait for the database', free2 >= 0 && free2 < 400, free2 + ' ms');
  await waitCount(page, 1, 5000);
  check('the photo exists within a moment', Date.now() - t < 5000);
  await page.waitForFunction(() => window.__cam.store.status().mode === 'memory', null, { timeout: 6000 });
  st = await status(page);
  check('store reports memory mode with the reason', st.mode === 'memory' && /did not respond/.test(st.reason) && st.inMemory === 1, JSON.stringify(st));
  await shutter(page); await waitCount(page, 2, 5000);
  await page.waitForFunction(() => !document.getElementById('toast').hidden && /kept in memory/.test(document.getElementById('toast').textContent), null, { timeout: 4000 }).catch(() => {});
  check('user is told captures are in memory only', /kept in memory/.test(await page.locator('#toast').textContent()), await page.locator('#toast').textContent());
  await setMode(page, 'video');
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1500);
  await shutter(page); await waitCount(page, 3, 8000);
  await page.locator('#gal').tap();
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile img').length === 3, null, { timeout: 8000 });
  check('gallery lists all three from memory', (await page.locator('#galgrid .tile').count()) === 3);
  check('gallery says they are in memory', /kept in memory/.test(await page.locator('#galnote').textContent()));
  await page.locator('#galgrid .tile').first().tap();
  await page.waitForFunction(() => !!document.querySelector('#viewstage video'), null, { timeout: 5000 });
  check('a capture held in memory opens in the viewer', (await page.locator('#viewstage video').count()) === 1);
  await page.locator('#viewback').tap(); await page.locator('#galclose').tap();
  // The database finally answers (the other tab was closed).
  await page.evaluate(() => { window.__storageOk = true; window.__release(); });
  await page.waitForFunction(() => { const s = window.__cam.store.status(); return s.mode === 'disk' && s.inMemory === 0 && s.pendingWrites === 0; }, null, { timeout: 10000 });
  check('everything kept in memory was written out once the disk answered', true);
  await page.evaluate(() => { IDBFactory.prototype.open = Object.getPrototypeOf(indexedDB).open; });
  await ctx.addInitScript(() => { window.__storageOk = true; });
  await page.reload(); await ready(page); await page.waitForTimeout(500);
  check('and it survives a relaunch', (await count(page)) === 3, 'count ' + (await count(page)));
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T46 writes that take far too long');
  ctx = await newCtx();
  page = await appPage(ctx, () => {
    // A put that keeps its transaction open for window.__slowPut ms before writing.
    const realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value) {
      const os = this;
      const wait = window.__slowPut || 0;
      if (!wait) return realPut.call(os, value);
      const untilT = performance.now() + wait;
      const first = os.count();
      const spin = () => { if (performance.now() < untilT) os.count().onsuccess = spin; else realPut.call(os, value); };
      first.onsuccess = spin;
      return first;
    };
  });
  await page.evaluate(() => { window.__cam.store.LIMITS.write = 500; window.__slowPut = 2500; });
  await shutter(page);
  const free3 = await until(page, () => !window.__cam.busy);
  await waitCount(page, 1, 4000);
  check('shutter and gallery do not wait for the slow write', free3 < 400 && (await count(page)) === 1, free3 + ' ms');
  await page.waitForFunction(() => window.__cam.store.status().mode === 'memory', null, { timeout: 4000 });
  check('gives up waiting after the limit and keeps the capture in memory', (await status(page)).memOnly === 1);
  await shutter(page); await waitCount(page, 2, 4000);
  await page.evaluate(() => { window.__slowPut = 0; });
  await page.waitForFunction(() => { const s = window.__cam.store.status(); return s.mode === 'disk' && s.inMemory === 0 && s.pendingWrites === 0; }, null, { timeout: 12000 });
  recs = await records(page);
  check('when the slow write finally lands, storage goes back to disk with no duplicates', recs.length === 2 && new Set(recs.map((r) => r.id)).size === 2, JSON.stringify(recs.map((r) => r.id)));
  await page.reload(); await ready(page); await page.waitForTimeout(500);
  check('both are on disk after a relaunch', (await count(page)) === 2);

  console.log('T47 connection dropped by the system between two captures');
  await page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...a) {
      if (this.name === 'camera-takes') return real.apply(this, a); // the pieces of recordings, see rescue.js
      IDBDatabase.prototype.transaction = real;
      throw new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError');
    };
  });
  await shutter(page); await waitCount(page, 3, 5000); await waitIdle(page, 8000);
  st = await status(page);
  check('reconnects by itself and writes the capture', st.mode === 'disk' && st.inMemory === 0, JSON.stringify(st));
  check('the reconnect was logged', page.cam.some((l) => /reconnecting/.test(l)));
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T48 slow developing never holds the shutter (a phone without the photo engine)');
  ctx = await newCtx();
  page = await appPage(ctx, () => {
    delete window.OffscreenCanvas; // no engine: everything is developed on the page
    // Encoding a full photo takes 1.2 s (thumbnails stay fast).
    const real = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
      const slow = this.width * this.height > 500000 ? 1200 : 0;
      setTimeout(() => real.call(this, cb, type, q), slow);
    };
  });
  await shutter(page);
  const free4 = await until(page, () => !window.__cam.busy);
  check('first shot: shutter free at once', free4 < 300, free4 + ' ms');
  check('first shot: shown in the gallery button immediately, before it is stored', await page.evaluate(() => !document.getElementById('galprev').hidden && window.__cam.jobs === 1) && (await count(page)) === 0);
  check('gallery button shows that it is working', await page.evaluate(() => document.getElementById('gal').classList.contains('working')));
  await page.waitForTimeout(150);
  await shutter(page);
  const free5 = await until(page, () => !window.__cam.busy);
  check('second shot taken while the first is still developing', free5 < 300 && (await page.evaluate(() => window.__cam.jobs)) === 2, free5 + ' ms');
  await page.locator('#gal').tap();
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile.developing').length > 0, null, { timeout: 3000 });
  check('gallery shows placeholders for shots being developed', (await page.locator('#galgrid .tile.developing').count()) >= 1);
  await page.waitForFunction(() => document.querySelectorAll('#galgrid .tile img').length === 2 && document.querySelectorAll('#galgrid .tile.developing').length === 0, null, { timeout: 8000 });
  check('and fills them in by itself when they are ready', true);
  await page.locator('#galclose').tap();
  await waitIdle(page, 8000);
  // Three quick taps: the third has to wait for room (two full-size photos may wait at most).
  await clearStore(page);
  for (let i = 0; i < 3; i++) { await page.locator('#shutter').tap({ force: true }); await page.waitForTimeout(120); } // force: do not wait for the press animation to settle
  const waiting = await page.evaluate(() => ({ jobs: window.__cam.jobs, busy: window.__cam.busy, grey: document.body.classList.contains('busy') }));
  check('third rapid shot waits its turn instead of piling up memory', waiting.jobs === 2 && waiting.busy && waiting.grey, JSON.stringify(waiting));
  await waitCount(page, 3, 12000); await waitIdle(page, 12000);
  recs = await records(page);
  check('all three are saved, in the order they were taken', recs.length === 3 && recs[0].id > recs[1].id && recs[1].id > recs[2].id, JSON.stringify(recs.map((r) => r.id)));
  check('instant preview has handed over to the stored thumbnail', await page.evaluate(() => document.getElementById('galprev').hidden && /blob:/.test(document.getElementById('gal').style.backgroundImage) && !document.getElementById('gal').classList.contains('working')));

  console.log('T49 a developing failure is reported and does not wedge the queue');
  await page.evaluate(() => {
    const cur = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
      if (this.width * this.height > 500000) { HTMLCanvasElement.prototype.toBlob = cur; setTimeout(() => cb(null), 50); return; }
      cur.call(this, cb, type, q);
    };
  });
  await shutter(page);
  await page.waitForFunction(() => /Could not save that photo/.test(document.getElementById('toast').textContent) && !document.getElementById('toast').hidden, null, { timeout: 6000 });
  check('failure is shown to the user', /Could not encode image/.test(await page.locator('#toast').textContent()), await page.locator('#toast').textContent());
  await waitIdle(page, 6000);
  check('nothing half-saved', (await count(page)) === 3);
  await shutter(page); await waitCount(page, 4, 8000); await waitIdle(page, 8000);
  check('the next photo saves normally', (await count(page)) === 4);
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T50 stopping a recording frees the camera at once, even when the recorder is slow to finish');
  ctx = await newCtx();
  page = await appPage(ctx, () => {
    const realStop = MediaRecorder.prototype.stop;
    MediaRecorder.prototype.stop = function () { setTimeout(() => realStop.call(this), window.__slowStop || 0); };
  });
  await setMode(page, 'video');
  await page.evaluate(() => { window.__slowStop = 2000; });
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1500);
  await shutter(page);
  const free6 = await until(page, () => !window.__cam.session && !document.body.classList.contains('recording') && document.getElementById('busy').hidden && !document.getElementById('modes').inert);
  check('controls back immediately', free6 >= 0 && free6 < 300, free6 + ' ms');
  check('the unfinished video is already announced on the gallery button', await page.evaluate(() => !document.getElementById('galprev').hidden && document.getElementById('gal').classList.contains('working')));
  // Start the next recording straight away, while the first is still being finished.
  await page.evaluate(() => { window.__slowStop = 0; });
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 5000 });
  check('a second recording starts while the first is still being finished', (await page.evaluate(() => window.__cam.jobs)) === 1 && (await count(page)) === 0);
  await page.waitForTimeout(1500);
  await shutter(page);
  await waitCount(page, 2, 10000); await waitIdle(page, 12000);
  recs = await records(page);
  check('both recordings are saved', recs.length === 2 && recs.every((r) => r.type === 'video' && r.size > 5000), JSON.stringify(recs.map((r) => r.size)));
  for (const r of recs) { v = await videoProbe(page, r.id, []); check('recording plays (' + Math.round(v.duration * 10) / 10 + ' s)', v.w > 0 && v.duration > 0.8, JSON.stringify(v)); }
  // Mode switch right after stop (the camera is reconfigured while the file is still being finished).
  await clearStore(page);
  await page.evaluate(() => { window.__slowStop = 1500; });
  await shutter(page); await page.waitForFunction(() => !!window.__cam.session); await page.waitForTimeout(1300);
  await shutter(page);
  await setMode(page, 'photo');
  await shutter(page);
  await waitCount(page, 2, 10000); await waitIdle(page, 12000);
  recs = await records(page);
  check('switching to Photo and shooting right after stop: video and photo both saved', recs.length === 2 && recs.some((r) => r.type === 'video' && r.size > 5000) && recs.some((r) => r.type === 'image'), JSON.stringify(recs.map((r) => r.type)));
  v = await videoProbe(page, recs.find((r) => r.type === 'video').id, []);
  check('that video is intact', v.w > 0 && v.duration > 0.8, JSON.stringify(v));
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T51 captures made with the previous versions are brought over');
  ctx = await newCtx();
  const seed = await ctx.newPage();
  await seed.goto(BASE + '/fx/qr.png');
  await seed.evaluate(async () => {
    const png = await (await fetch('/fx/coffee.png')).blob();
    await new Promise((res, rej) => {
      const r = indexedDB.open('camera-app', 2);
      r.onupgradeneeded = () => { const os = r.result.createObjectStore('media', { keyPath: 'id', autoIncrement: true }); os.createIndex('created', 'created'); };
      r.onsuccess = () => {
        const d = r.result; const t = d.transaction('media', 'readwrite'); const s = t.objectStore('media');
        s.add({ type: 'image', blob: png, thumb: png, created: Date.now() - 3600 * 1000, w: 600, h: 400, mode: 'photo', size: png.size });
        s.add({ type: 'video', blob: png, poster: png, created: Date.now() - 7200 * 1000, duration: 3 }); // version-1 shape
        s.add({ type: 'image', blob: png, created: Date.now() - 30 * 3600 * 1000, w: 1, h: 1 }); // expired
        t.oncomplete = () => { d.close(); res(); }; t.onerror = () => rej(t.error);
      };
      r.onerror = () => rej(r.error);
    });
  });
  await seed.close();
  page = await appPage(ctx);
  await page.waitForFunction(() => window.__cam.store.count().then((n) => n === 2), null, { timeout: 8000 });
  await waitIdle(page, 8000);
  recs = await records(page);
  check('the two unexpired captures arrive, newest first', recs.length === 2 && recs[0].type === 'image' && recs[0].w === 600 && recs[1].type === 'video' && recs[1].duration === 3 && recs[1].thumb > 0, JSON.stringify(recs));
  const left = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('camera-app'); r.onsuccess = () => { const q = r.result.transaction('media').objectStore('media').count(); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }));
  check('the old database is emptied (expired one included)', left === 0, 'left ' + left);
  await page.reload(); await ready(page); await page.waitForTimeout(800);
  check('no duplicates on the next launch', (await count(page)) === 2);
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T51a a browser that takes no files into its database (Safari in a private tab)');
  ctx = await newCtx();
  page = await appPage(ctx, () => {
    const real = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v) {
      if (![v.blob, v.thumb, v.original].some((x) => x instanceof Blob)) return real.apply(this, arguments);
      const req = this.count();
      Object.defineProperty(this.transaction, 'error', { value: new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError') });
      this.transaction.abort();
      return req;
    };
  });
  await shutter(page); await waitCount(page, 1, 8000); await waitIdle(page, 8000);
  await shutter(page); await waitCount(page, 2, 8000); await waitIdle(page, 8000);
  st = await status(page);
  check('photos are written all the same, as bytes', st.mode === 'disk' && st.inMemory === 0 && st.memOnly === 0, JSON.stringify(st));
  await page.reload(); await ready(page); await page.waitForTimeout(500);
  recs = await records(page);
  check('and come back as files after a relaunch', recs.length === 2 && recs.every((r) => r.mime === 'image/jpeg' && r.size > 10000 && r.thumb > 500 && r.w === 960), JSON.stringify(recs));
  check('nobody was bothered with it', page.errors.length === 0 && (await page.evaluate(() => document.getElementById('toast').hidden)), page.errors.join(' | '));
  await ctx.close();

  // -------------------------------------------------------------------------------------------
  console.log('T51b an improved version takes the place of a capture');
  ctx = await newCtx();
  page = await appPage(ctx);
  const swapped = await page.evaluate(async () => {
    const s = window.__cam.store;
    const blob = (t) => new Blob([t], { type: 'video/mp4' });
    const text = async (uid) => { const r = await s.get(uid); return r && (await r.blob.text()) + '|' + (r.original ? await r.original.text() : '-') + '|' + r.created + '|' + r.size; };
    const now = Date.now();
    const out = {};
    // while its first write is still waiting
    const a = s.add({ type: 'video', blob: blob('first'), created: now - 3000 });
    const swap = await s.replace(a.uid, { blob: blob('better'), original: a.blob });
    out.early = [!!swap, swap.uid === a.uid, await text(a.uid) === 'better|first|' + (now - 3000) + '|6'];
    await s.settled();
    out.stored = await text(a.uid) === 'better|first|' + (now - 3000) + '|6';
    // from disk, and seen by the list at once
    const b = s.add({ type: 'video', blob: blob('bbb'), created: now - 2000 });
    await s.settled();
    await s.replace(b.uid, { blob: blob('BBBB'), original: b.blob });
    const list = await s.all();
    out.list = [list.length === 2, list[0].uid === b.uid, await list[0].blob.text() === 'BBBB'];
    await s.settled();
    // deleted meanwhile: stays deleted, also when the delete falls between replacing and writing
    const c = s.add({ type: 'video', blob: blob('c'), created: now - 1000 });
    await s.replace(c.uid, { blob: blob('CC') });
    await s.del(c.uid);
    await s.settled();
    out.deleted = [await s.get(c.uid) === null, (await s.replace(c.uid, { blob: blob('CCC') })) === null];
    await s.settled();
    out.count = await s.count();
    return { ...out, a: a.uid, b: b.uid };
  });
  check('it replaces a capture that is still being written', swapped.early.every(Boolean) && swapped.stored, JSON.stringify(swapped));
  check('it shows in the gallery at once, in the same place', swapped.list.every(Boolean), JSON.stringify(swapped));
  check('a capture deleted meanwhile does not come back', swapped.deleted.every(Boolean) && swapped.count === 2, JSON.stringify(swapped));
  await page.reload(); await ready(page); await waitIdle(page);
  const after = await page.evaluate(async ([a, b]) => { const s = window.__cam.store; const r = [await s.get(a), await s.get(b)]; return [await r[0].blob.text(), await r[0].original.text(), await r[1].blob.text(), await s.count()]; }, [swapped.a, swapped.b]);
  check('both versions are on the disk after a restart', after.join() === 'better,first,BBBB,2', after.join());
  check('no console errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
} finally {
  await browser.close(); stopServer();
}
const r = summary();
console.log(`\n${r.passes} passed, ${r.failures} failed`);
process.exit(r.failures ? 1 : 0);
