// Group 19: recordings survive a crash (src/rescue.js). The app is really killed here: the renderer is crashed in the
// middle of a recording, then the app is opened again in the same browser profile.
// It takes about three minutes. Only some parts:  node test/t19.mjs pieces crash gallery left disk webm webkit
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { startServer, stopServer, launch, BASE, MOCK, TEST, OUT } from './lib.mjs';
import { ready, count, waitCount, waitIdle, records, videoProbe, setMode, shutter, color, MARK, check, summary, NOISE } from './h.mjs';
import { join, Take, LIMITS, start, review } from '../src/rescue.js';
import * as store from '../src/store.js';
import { readMp4 } from '../src/mp4io.js';

const wanted = process.argv.slice(2);
const part = (name) => !wanted.length || wanted.includes(name);

// ---------------------------------------------------------------------------------------------
const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4)); return b; };
const box = (type, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([u32(b.length + 8), Buffer.from(type), b]); };
/** ftyp + moov + n fragments of `per` frames (1/30 s each). Laid out like Safari's recordings: empty tables, moof + mdat pairs. */
function fragmented(n, per, frame) {
  const avcC = box('avcC', Buffer.from([1, 66, 0, 42, 255, 225, 0, 0, 1, 0, 0]));
  const entry = box('avc1', u32(0, 1, 0, 0, 0, 0), Buffer.from([2, 208, 5, 0]), u32(0x480000, 0x480000, 0), Buffer.alloc(38), avcC);
  const stbl = box('stbl', box('stsd', u32(0, 1), entry), box('stts', u32(0, 0)), box('stsc', u32(0, 0)), box('stsz', u32(0, 0, 0)), box('stco', u32(0, 0)));
  const mdia = box('mdia', box('mdhd', u32(0, 0, 0, 30, 0, 0)), box('hdlr', u32(0, 0), Buffer.from('vide'), u32(0, 0, 0), Buffer.from('v\0')), box('minf', stbl));
  const trak = box('trak', box('tkhd', u32(3, 0, 0, 1), Buffer.alloc(68)), mdia);
  const moov = box('moov', box('mvhd', u32(0, 0, 0, 600, 0), Buffer.alloc(80)), trak, box('mvex', box('trex', u32(0, 1, 1, 0, 0, 0))));
  const parts = [box('ftyp', Buffer.from('iso5'), u32(0), Buffer.from('iso5')), moov];
  const ends = [];
  let at = parts[0].length + moov.length;
  for (let k = 0; k < n; k++) {
    const moof = (off) => box('moof', box('mfhd', u32(0, k + 1)), box('traf', box('tfhd', u32(0x20000, 1)), box('tfdt', u32(0, k * per)), box('trun', u32(0x301, per, off), ...Array.from({ length: per }, () => u32(1, frame)))));
    const head = moof(moof(0).length + 8);
    const mdat = box('mdat', Buffer.alloc(per * frame, k + 1));
    parts.push(head, mdat);
    ends.push((at += head.length + mdat.length));
  }
  return { file: Buffer.concat(parts), ends };
}
const cutUp = (buf, size) => { const out = []; for (let p = 0; p < buf.length; p += size) out.push(new Blob([buf.subarray(p, p + size)])); return out; };
if (part('pieces')) {
  console.log('T190 pieces of a fragmented MP4, cut off at any byte');
  const { file, ends } = fragmented(5, 3, 260);
  const wrong = [];
  for (let cut = 0; cut <= file.length; cut++) {
    const whole = ends.filter((e) => e <= cut).length; // complete fragments in the file
    const r = await join(cutUp(file.subarray(0, cut), 371), 'video/mp4');
    if (!whole) { if (r) wrong.push(cut + ': something out of nothing'); continue; }
    if (!r || r.blob.size !== ends[whole - 1] || Math.abs(r.seconds - whole / 10) > 1e-6) wrong.push(cut + ': ' + (r ? r.blob.size + ' bytes, ' + r.seconds + ' s' : 'nothing') + ' for ' + whole);
    else if (!file.subarray(0, r.blob.size).equals(Buffer.from(await r.blob.arrayBuffer()))) wrong.push(cut + ': other content');
    else if ((await readMp4(r.blob)).video.n !== whole * 3) wrong.push(cut + ': samples missing');
  }
  check('everything up to the last complete fragment is kept, at each of ' + file.length + ' places', wrong.length === 0, wrong.slice(0, 4).join(' | '));
}
if (part('pieces')) {
  const { file } = fragmented(30, 30, 20000); // 18 MB in 30 fragments
  const real = Blob.prototype.arrayBuffer;
  let bytes = 0;
  let most = 0;
  Blob.prototype.arrayBuffer = function () { bytes += this.size; most = Math.max(most, this.size); return real.call(this); };
  const r = await join(cutUp(file.subarray(0, file.length - 5), 600123), 'video/mp4');
  Blob.prototype.arrayBuffer = real;
  check('a long recording is not read into memory to be put together', r.seconds === 29 && bytes < file.length * 0.08 && most <= 600123, `${bytes} of ${file.length} bytes read, at most ${most} at once`);
}

// ---------------------------------------------------------------------------------------------
if (part('pieces')) {
  console.log('T190a the disk while recording (a stand-in for IndexedDB that fails on demand)');
  const disk = { mode: 'ok', kept: [], asked: 0 };
  const transaction = () => {
    const t = { error: null, abort() {}, objectStore: (name) => ({ put: (v, key) => (name === 'pieces' ? puts.push([key[1], v]) : files.push(v.thumb)) }) };
    const puts = [];
    const files = [];
    const mode = disk.mode;
    disk.asked++;
    setTimeout(() => {
      const blobs = [...files, ...puts.map((p) => p[1].blob)].some((x) => x instanceof Blob);
      if (mode === 'takes nothing' || (mode === 'refuses files' && blobs)) { t.error = new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError'); return t.onabort(); }
      if (mode === 'ok' || mode === 'refuses files') { for (const [n, v] of puts) disk.kept[n] = v; t.oncomplete(); }
      if (mode === 'aborts') t.onabort(); // what iOS does to running transactions when it suspends the app
      if (mode === 'is full') { t.error = new DOMException('no room', 'QuotaExceededError'); t.onabort(); }
    }, 5);
    return t;
  };
  globalThis.indexedDB = { open() { const r = { result: (disk.db = { transaction, close() {} }) }; setTimeout(() => r.onsuccess(), 1); return r; } };
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  LIMITS.write = 60;
  /** Records six pieces; the disk is in a bad mood while the pieces from `a` to `b` arrive. */
  const take = async (mode, a, b) => {
    Object.assign(disk, { mode: 'ok', kept: [], asked: 0 });
    const t = new Take({ thumb: new Blob(['picture'], { type: 'image/jpeg' }) });
    for (let i = 0; i < 6; i++) { disk.mode = i >= a && i <= b ? mode : 'ok'; t.add(new Blob(['piece ' + i])); await nap(30); }
    await nap(60);
    return (await Promise.all(disk.kept.map((p) => (p.blob instanceof Blob ? p.blob : new Blob([p.blob.bytes])).text()))).join() + (t.queue ? '' : ' given up');
  };
  const all = [0, 1, 2, 3, 4, 5].map((i) => 'piece ' + i).join();
  let got = await take('aborts', 1, 2);
  check('two aborted transactions: every piece gets there after all, in order', got === all, got);
  got = await take('hangs', 1, 1);
  check('a disk that hangs for a while: the same', got === all, got);
  got = await take('aborts', 1, 5);
  check('a disk that stays broken is left alone after three attempts', got === 'piece 0 given up' && disk.asked === 4, got + ', asked ' + disk.asked + ' times');
  got = await take('is full', 2, 5);
  check('a full disk is asked once, not with every piece', got === 'piece 0,piece 1 given up' && disk.asked === 3, got + ', asked ' + disk.asked + ' times');
  got = await take('takes nothing', 0, 5);
  check('a database that takes neither files nor bytes is asked once for each', got === ' given up' && disk.asked === 2, got + ', asked ' + disk.asked + ' times');
  got = await take('refuses files', 0, 5);
  check('a database that refuses files gets their bytes, and is not offered files again', got === all && disk.asked === 7, got + ', asked ' + disk.asked + ' times');
  LIMITS.bytes = 60; // of which the recording before this one still holds 42
  got = await take('refuses files', 0, 5);
  check('all recordings together keep only so much as bytes', got === 'piece 0,piece 1 given up', got);
  disk.db.onclose(); // iOS does this at any time; the next part has another disk
  delete globalThis.indexedDB;
}
if (part('pieces')) {
  // Two rules of WebKit: the file of a row is gone as soon as the row is deleted or written again. And for as long as the page
  // lives, a stored blob stays what it was made from, also when it is read from the database again.
  console.log('T190b the next start, with files that behave as in WebKit');
  const order = (x) => (typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2);
  const compare = (a, b) => {
    if (order(a) !== order(b)) return order(a) - order(b);
    if (!Array.isArray(a)) return a < b ? -1 : a > b ? 1 : 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = compare(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  };
  const disk = {}; // database -> store -> [{ key, row, out: the files handed out }]
  const dead = new WeakSet();
  const made = new WeakMap(); // blob -> the blobs it was made from
  const isDead = (b) => dead.has(b) || (made.get(b) || []).some(isDead);
  const Real = Blob;
  const { arrayBuffer, slice } = Real.prototype;
  Real.prototype.arrayBuffer = function () { return isDead(this) ? Promise.reject(new DOMException('The object can not be found here.', 'NotFoundError')) : arrayBuffer.call(this); };
  Real.prototype.slice = function (...a) { const b = slice.apply(this, a); made.set(b, [this]); return b; };
  globalThis.Blob = class extends Real {
    static [Symbol.hasInstance](x) { return x instanceof Real; }
    constructor(parts = [], o = {}) { super(parts, o); made.set(this, parts.filter((p) => p instanceof Real)); }
  };
  const files = (row) => Object.values(row).filter((x) => x instanceof Blob);
  const inside = (q) => (k) => q === undefined || q === null || (q.from ? compare(k, q.from) >= 0 && compare(k, q.to) <= 0 : compare(k, q) === 0);
  const handOut = (e) => Object.fromEntries(Object.entries(e.row).map(([k, v]) => { if (v instanceof Blob) e.out.push((v = v.slice(0, v.size, v.type))); return [k, v]; }));
  globalThis.IDBKeyRange = { bound: (from, to) => ({ from, to }) };
  globalThis.indexedDB = {
    databases: async () => [],
    open(name) {
      const stores = (disk[name] ??= {});
      const fresh = !Object.keys(stores).length;
      const transaction = () => {
        const t = { error: null, abort() {} };
        const jobs = [];
        const ask = (fn) => { const r = {}; jobs.push(() => { r.result = fn(); if (r.onsuccess) r.onsuccess(); }); return r; };
        const drop = (rows, q) => { for (const e of rows.filter((x) => inside(q)(x.key))) { e.out.forEach((b) => dead.add(b)); rows.splice(rows.indexOf(e), 1); } };
        t.objectStore = (n) => {
          const { rows, keyPath } = stores[n];
          return {
            put: (row, key = row[keyPath]) => ask(() => {
              if (files(row).some(isDead)) throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
              drop(rows, key);
              rows.push({ key, row: { ...row }, out: [] });
              rows.sort((a, b) => compare(a.key, b.key));
            }),
            get: (q) => ask(() => rows.filter((e) => inside(q)(e.key)).map(handOut)[0]),
            getAll: (q, most) => ask(() => rows.filter((e) => inside(q)(e.key)).slice(0, most).map(handOut)),
            getAllKeys: (q) => ask(() => rows.filter((e) => inside(q)(e.key)).map((e) => e.key)),
            count: () => ask(() => rows.length),
            delete: (q) => ask(() => drop(rows, q)),
            count: () => ask(() => rows.length),
            openCursor: () => ask(() => null),
          };
        };
        setTimeout(() => { try { while (jobs.length) jobs.shift()(); t.oncomplete(); } catch (e) { t.error = e; t.onabort(); } }, 1);
        return t;
      };
      const r = { result: { transaction, close() {}, objectStoreNames: { contains: (n) => !!stores[n] }, createObjectStore: (n, o = {}) => (stores[n] = { rows: [], keyPath: o.keyPath }) } };
      setTimeout(() => { if (fresh) r.onupgradeneeded(); r.onsuccess(); }, 1);
      return r;
    },
  };
  const { file, ends } = fragmented(4, 30, 900);
  const created = Date.now() - 90000;
  const info = { uid: 'left-behind', mode: 'video', created, thumb: new Blob(['picture'], { type: 'image/jpeg' }), w: 720, h: 1280, began: created, type: 'video/mp4' };
  disk['camera-takes'] = { takes: { keyPath: 'uid', rows: [{ key: info.uid, row: info, out: [] }] }, pieces: { rows: cutUp(file.subarray(0, file.length - 50), 20000).map((blob, i) => ({ key: [info.uid, i], row: { blob, at: created + 4000 }, out: [] })) } };
  LIMITS.start = 1;
  const found = await new Promise((r) => { setTimeout(() => r(0), 4000); store.init({ onChange: review }); start({ onFound: r }); });
  await store.settled();
  await new Promise((r) => setTimeout(r, 300));
  const row = (Object.values(disk).find((d) => d.media)?.media.rows || [])[0]?.row;
  const film = row ? Buffer.from(await arrayBuffer.call(row.blob)) : Buffer.alloc(0); // as the next start will find it
  check('the recording is stored in the gallery, whole and with its picture', found === 1 && film.equals(file.subarray(0, ends[2])) && row.thumb && (await row.thumb.text()) === 'picture', JSON.stringify({ found, bytes: film.length, of: ends[2], picture: !!row?.thumb, gallery: store.status() }));
  const now = await store.get(info.uid).then((r) => r.blob.arrayBuffer()).then((b) => b.byteLength, (e) => e.name);
  check('it can be played before that, too', now === ends[2], now + ' of ' + ends[2]);
  await store.del(info.uid);
  await new Promise((r) => setTimeout(r, 200));
  check('its pieces go together with it', disk['camera-takes'].pieces.rows.length === 0 && disk['camera-takes'].takes.rows.length === 0, disk['camera-takes'].pieces.rows.length + ' pieces left');
  Object.assign(Real.prototype, { arrayBuffer, slice });
  globalThis.Blob = Real;
  delete globalThis.indexedDB;
  delete globalThis.IDBKeyRange;
}

// ---------------------------------------------------------------------------------------------
const inChrome = ['crash', 'gallery', 'left', 'disk', 'webm'].some(part);
if (inChrome || part('webkit')) await startServer();
const browser = inChrome ? await launch() : null;
const newCtx = () => browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
async function appPage(ctx, ...inits) {
  const page = await ctx.newPage();
  page.errors = [];
  page.looked = new Promise((r) => page.on('console', (m) => /rescue: (looked|could not look)/.test(m.text()) && r()));
  page.on('console', (m) => { const t = m.text(); if ((m.type() === 'error' || m.type() === 'warning') && !NOISE.test(t)) page.errors.push('[' + m.type() + '] ' + t); if (process.env.VERBOSE && t.includes('[cam]')) console.log('     ' + t.slice(0, 220)); });
  page.on('pageerror', (e) => page.errors.push('[pageerror] ' + e.message));
  await page.addInitScript({ path: MOCK });
  // Every message the user gets to see, in order.
  await page.addInitScript(() => { window.__said = []; document.addEventListener('DOMContentLoaded', () => { const t = document.getElementById('toast'); new MutationObserver(() => t.textContent && window.__said.push(t.textContent)).observe(t, { childList: true }); }); });
  for (const init of inits) await page.addInitScript(init);
  await page.goto(BASE + '/app/index.html');
  await ready(page);
  return page;
}
/** Recordings and pieces on disk. */
const left = (page) => page.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('camera-takes');
  r.onupgradeneeded = () => r.transaction.abort(); // the app has not made it yet: leave that to the app
  r.onerror = () => res({ takes: 0, pieces: 0 });
  r.onsuccess = () => {
    const t = r.result.transaction(['takes', 'pieces']);
    const a = t.objectStore('takes').count();
    const b = t.objectStore('pieces').count();
    t.oncomplete = () => { r.result.close(); res({ takes: a.result, pieces: b.result }); };
    t.onerror = () => rej(t.error);
  };
}));
async function until(what, fn, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('waited in vain: ' + what);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const nothingLeft = (page) => until('pieces deleted', async () => { const l = await left(page); return l.takes + l.pieces === 0; }).then(() => true, () => false);
const recordFor = async (page, pieces) => {
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
  const t0 = Date.now();
  await until(pieces + ' pieces on disk', async () => (await left(page)).pieces >= pieces).catch((e) => console.log('       ' + e.message));
  return () => (Date.now() - t0) / 1000;
};
async function crash(page) {
  const cdp = await page.context().newCDPSession(page);
  const gone = page.waitForEvent('crash');
  cdp.send('Page.crash').catch(() => {});
  await gone;
  await page.close();
}
const said = (page) => page.evaluate(() => window.__said.slice());
/** The look for left-over recordings is over. Was the user told about one? */
const recovered = async (page) => { await Promise.race([page.looked, new Promise((r) => setTimeout(r, 15000))]); await page.waitForTimeout(50); return (await said(page)).some((t) => /^Recovered a recording$/.test(t)); };
/** The newest recording as a player sees it. */
const probe = async (page, points = []) => { const r = (await records(page)).find((x) => x.type === 'video'); const none = { duration: -1, px: points.map(() => [0, 0, 0]) }; return r ? videoProbe(page, r.id, points).catch((e) => ({ ...none, error: e.message })) : none; };

// Writing a video to the gallery takes for ever; everything else works.
const slowGallery = () => {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) {
    if (this.name !== 'media' || a[0].type !== 'video') return put.apply(this, a);
    const os = this;
    const first = os.count();
    const spin = () => (os.count().onsuccess = spin);
    first.onsuccess = spin;
    return first;
  };
};
/** The database whose name is in window.__asleep loses its connection and does not answer. */
const sleepy = () => {
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (name, ...a) { return name === window.__asleep ? {} : open.call(this, name, ...a); };
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...a) { if (this.name === window.__asleep) throw new DOMException('connection lost', 'InvalidStateError'); return transaction.apply(this, a); };
};
const asleep = () => { window.__asleep = 'camera-takes'; };
/** Sets time limits as soon as the app is there, before it looks for recordings. */
const limits = `{ const id = setInterval(() => { if (!window.__cam) return; clearInterval(id); Object.assign(window.__cam.rescue.LIMITS, { open: 200, again: 1500 }); window.__cam.store.LIMITS.write = 1500; }, 5); }`;

let ctx, page, length, recs, r, p;
try {
  if (part('crash')) {
  // -------------------------------------------------------------------------------------------
  console.log('T191 the app dies in the middle of a recording');
  ctx = await newCtx();
  page = await appPage(ctx);
  await setMode(page, 'video');
  const tapped = Date.now();
  length = await recordFor(page, 3);
  const died = length();
  await crash(page);
  const dead = length(); // on a busy computer it goes on recording for a moment
  page = await appPage(ctx);
  check('the user is told', await recovered(page), (await said(page)).join(' | '));
  recs = await records(page);
  r = recs[0] || {};
  check('the recording is in the gallery, with its picture and mode', recs.length === 1 && r.type === 'video' && r.mode === 'video' && r.w === 720 && r.h === 1280 && r.thumb > 500 && r.mime === 'video/mp4', JSON.stringify(recs));
  const created = await page.evaluate(async () => ((await window.__cam.store.all())[0] || {}).created);
  check('it carries the time of the recording, not of the recovery', created >= tapped - 100 && created < tapped + 3000, created - tapped + ' ms after the tap');
  p = await probe(page, [MARK.red, MARK.green]);
  check('it plays, up to the last seconds before the end', p.duration > died - 3.5 && p.duration < dead + 0.5 && color.isRed(p.px[0]) && color.isGreen(p.px[1]) && p.hasAudio, `${p.duration} s of ${died} to ${dead} s ` + JSON.stringify(p));
  check('the gallery shows its real length', Math.abs(r.duration - p.duration) <= 0.6, r.duration + ' for ' + p.duration);
  await waitIdle(page); await page.waitForTimeout(500);
  check('its pieces stay while the app runs (WebKit plays it from them)', (await left(page)).takes === 1, JSON.stringify(await left(page)));
  check('nothing was logged as an error', page.errors.length === 0, page.errors.join(' | '));
  await page.close();
  page = await appPage(ctx);
  check('the next start says nothing, has it once, and deletes the pieces', !(await recovered(page)) && (await count(page)) === 1 && (await nothingLeft(page)), (await count(page)) + ' ' + (await said(page)).join(' | ') + JSON.stringify(await left(page)));
  p = await probe(page);
  check('and it still plays', Math.abs(p.duration - r.duration) <= 0.6, JSON.stringify(p));

  console.log('T192 a recording that ends normally');
  await setMode(page, 'video');
  await recordFor(page, 1);
  await page.waitForTimeout(1500);
  await shutter(page);
  await waitCount(page, 2); await waitIdle(page);
  check('its pieces are deleted as soon as the file is on disk', await nothingLeft(page), JSON.stringify(await left(page)));
  p = await probe(page);
  check('and the file plays', p.duration > 1, JSON.stringify(p));

  console.log('T193 the app dies before the first piece');
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
  await crash(page);
  page = await appPage(ctx);
  check('nothing is made up', !(await recovered(page)) && (await count(page)) === 2 && (await left(page)).takes === 0, JSON.stringify(await left(page)));

  // -------------------------------------------------------------------------------------------
  console.log('T194 another tab is recording');
  await setMode(page, 'video');
  await recordFor(page, 2);
  const tab = await appPage(ctx);
  check('its recording is left alone', !(await recovered(tab)) && (await count(tab)) === 2 && (await left(tab)).takes === 1, JSON.stringify(await left(tab)) + (await said(tab)).join(' | '));
  await shutter(page);
  await waitCount(page, 3); await waitIdle(page);
  p = await probe(page);
  check('it is saved once, complete', (await count(page)) === 3 && p.duration > 3 && (await nothingLeft(page)), (await count(page)) + ' ' + p.duration);
  await ctx.close();
  }

  if (part('gallery')) {
  // -------------------------------------------------------------------------------------------
  console.log('T195 stopped, but the gallery could not store it');
  ctx = await newCtx();
  page = await appPage(ctx, slowGallery);
  await setMode(page, 'video');
  length = await recordFor(page, 2);
  await shutter(page);
  const stopped = length();
  await waitCount(page, 1);
  await page.waitForTimeout(500); // the last piece
  await crash(page);
  page = await appPage(ctx);
  await page.locator('#gal').tap();
  check('it is back after the next start', await recovered(page));
  p = await probe(page);
  check('to the very end', p.duration > stopped - 0.6, `${p.duration} s of ${stopped} s`);
  await waitIdle(page);
  await page.locator('#galclose').tap(); await page.waitForTimeout(500);
  const stay = (await left(page)).takes;
  await page.evaluate(async () => { const s = window.__cam.store; await s.del((await s.all())[0].uid); });
  check('its pieces go when the user deletes it, not before', stay === 1 && (await nothingLeft(page)), stay + ', then ' + JSON.stringify(await left(page)));

  console.log('T196 deleted by the user while the gallery held it in memory only');
  await page.close();
  page = await appPage(ctx, slowGallery);
  await page.evaluate(() => { window.__cam.store.LIMITS.write = 400; });
  await setMode(page, 'video');
  await recordFor(page, 2);
  await shutter(page);
  await page.waitForFunction(() => window.__cam.store.status().memOnly === 1, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  check('the pieces are kept, they are the only copy on disk', (await left(page)).takes === 1, JSON.stringify(await left(page)));
  await page.evaluate(async () => { const s = window.__cam.store; await s.del((await s.all())[0].uid); });
  check('they go together with it', await nothingLeft(page), JSON.stringify(await left(page)));
  await ctx.close();
  }

  if (part('left')) {
  // -------------------------------------------------------------------------------------------
  console.log('T197 left-over pieces: attempts, Delete all, 24 hours');
  ctx = await newCtx();
  page = await appPage(ctx);
  await setMode(page, 'video');
  await recordFor(page, 2);
  await crash(page);
  const desk = await ctx.newPage(); // same origin, without the app
  await desk.goto(BASE + '/fx/qr.png');
  const change = (what) => desk.evaluate((what) => new Promise((res, rej) => {
    const r = indexedDB.open('camera-takes');
    r.onsuccess = () => {
      const t = r.result.transaction('takes', 'readwrite');
      t.objectStore('takes').getAll().onsuccess = (e) => { for (const x of e.target.result) t.objectStore('takes').put({ ...x, ...what }); };
      t.oncomplete = () => { r.result.close(); res(); };
      t.onerror = () => rej(t.error);
    };
  }), what);
  const tries = () => desk.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('camera-takes');
    r.onsuccess = () => { const q = r.result.transaction('takes').objectStore('takes').getAll(); q.onsuccess = () => { r.result.close(); res(q.result.map((x) => x.tries || 0).join()); }; };
  }));
  await change({ tries: 3 });
  page = await appPage(ctx, sleepy, limits);
  check('a recording that failed three times is not tried again', !(await recovered(page)) && (await count(page)) === 0 && (await left(page)).takes === 1, JSON.stringify(await left(page)));
  await setMode(page, 'photo'); await shutter(page); await waitCount(page, 1); await waitIdle(page);
  await page.locator('#gal').tap();
  await page.locator('#galgrid .tile img').first().waitFor();
  await page.evaluate(asleep);
  await page.locator('#galclear').tap(); await page.locator('#dialogyes').tap();
  await until('the gallery is empty', async () => (await count(page)) === 0);
  await page.waitForTimeout(500);
  const waits = (await left(desk)).takes;
  await page.evaluate(() => { window.__asleep = ''; });
  await page.locator('#galclose').tap();
  await shutter(page); await waitCount(page, 1); await waitIdle(page);
  check('"Delete all" removes it for good, if need be when the database answers again', waits === 1 && (await nothingLeft(desk)), waits + ' ' + JSON.stringify(await left(desk)));
  await page.evaluate(() => window.__cam.store.clear());
  await setMode(page, 'video');
  await recordFor(page, 2);
  await crash(page);
  await change({ tries: 0, created: Date.now() - 25 * 3600 * 1000 });
  page = await appPage(ctx);
  check('after 24 hours it is deleted, not brought back', !(await recovered(page)) && (await count(page)) === 0 && (await left(page)).pieces === 0, JSON.stringify(await left(page)));
  await setMode(page, 'video');
  await recordFor(page, 3); // Chrome's first pieces are only the header of the file
  await crash(page);
  await change({ tries: 1 });
  page = await appPage(ctx, sleepy, asleep, limits, slowGallery);
  const early = await recovered(page);
  await page.evaluate(() => { window.__asleep = ''; });
  const late = await page.waitForFunction(() => window.__said.includes('Recovered a recording'), null, { timeout: 8000 }).then(() => true, () => false);
  check('a database that does not answer at the start is asked again', !early && late, (await said(page)).join(' | '));
  const during = await tries();
  const after = await until('the attempt is taken back', async () => (await tries()) === '1').catch(() => false);
  check('an attempt does not count when only the disk had no room', during === '2' && after === true, during + ', then ' + (await tries()));
  await page.close();
  // As after a crash in the moment between storing the file and deleting its pieces.
  await desk.evaluate(() => new Promise((res, rej) => {
    const a = indexedDB.open('camera-takes');
    a.onsuccess = () => { a.result.transaction('takes').objectStore('takes').getAll().onsuccess = (e) => {
      const { uid, created } = e.target.result[0] || {};
      a.result.close();
      if (!uid) return rej(new Error('there is no recording to go on with'));
      const b = indexedDB.open('camera-roll');
      b.onsuccess = () => {
        const t = b.result.transaction('media', 'readwrite');
        t.objectStore('media').put({ uid, created, type: 'video', mode: 'video', blob: new Blob(['the whole file'], { type: 'video/mp4' }), thumb: null, w: 1, h: 1, duration: 9, size: 14, original: null });
        t.oncomplete = () => { b.result.close(); res(); };
        t.onerror = () => rej(t.error);
      };
    }; };
  }));
  page = await appPage(ctx, sleepy, () => { window.__asleep = 'camera-roll'; }, limits);
  await page.looked;
  await page.evaluate(() => { window.__asleep = ''; window.__cam.store.retry(); });
  const tidied = await nothingLeft(desk);
  const has = await page.evaluate(async () => Promise.all((await window.__cam.store.all()).map((x) => x.blob.text())));
  check('the whole file stays when the gallery cannot say at the start that it has it', tidied && has.length === 1 && has[0] === 'the whole file' && !(await said(page)).some((t) => /Recovered/.test(t)), tidied + ' ' + has.map((x) => x.slice(0, 20)) + ' ' + (await said(page)).join(' | '));
  await ctx.close();
  }

  if (part('disk')) {
  // -------------------------------------------------------------------------------------------
  console.log('T198 the disk lets us down');
  ctx = await newCtx();
  page = await appPage(ctx, sleepy, asleep, limits);
  await setMode(page, 'video');
  await shutter(page);
  await page.waitForFunction(() => !!window.__cam.session, null, { timeout: 8000 });
  await page.waitForTimeout(3500);
  const free = await page.evaluate(() => new Promise((res) => { const t0 = performance.now(); document.getElementById('shutter').click(); const tick = () => (window.__cam.session ? requestAnimationFrame(tick) : res(performance.now() - t0)); tick(); }));
  await waitCount(page, 1).catch(() => {}); await waitIdle(page);
  p = await probe(page, [MARK.red]);
  check('the database never answers: the recording is saved as before, the controls are free at once', (await count(page)) === 1 && p.duration > 2.3 && color.isRed(p.px[0]) && free < 300, `${p.duration} s, free after ${Math.round(free)} ms`);
  await page.evaluate(() => { window.__asleep = ''; });
  await page.waitForFunction(() => { const s = window.__cam.store.status(); return s.mode === 'disk' && !s.pendingWrites; }, null, { timeout: 40000 }).catch(() => {});
  /** Files a recording of 2 MB while there is room for so many bytes. What happens first on the disk? */
  const order = (room, fails = 0) => page.evaluate(async ([room, fails]) => {
    const { rescue } = window.__cam;
    const seen = [];
    const { put, delete: del } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...a) { if (this.name === 'media') seen.push('file'); return put.apply(this, a); };
    IDBObjectStore.prototype.delete = function (...a) { if (this.name === 'pieces') seen.push('pieces gone'); return del.apply(this, a); };
    const piece = new Blob([new Uint8Array(1e6)], { type: 'video/mp4' });
    const t = new rescue.Take({});
    t.add(piece); t.add(piece);
    const wait = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); };
    await wait(() => t.count === 2);
    Object.assign(t, { room, fails });
    await rescue.file(t, { type: 'video', blob: new Blob([piece, piece]), created: Date.now(), mode: 'video' });
    await wait(() => seen.length === 2);
    Object.assign(IDBObjectStore.prototype, { put, delete: del });
    return seen.join();
  }, [room, fails]);
  let first = await order(1e9);
  check('room for both: the pieces go when the file is on disk', first === 'file,pieces gone', first);
  first = await order(1e9, 1);
  check('... also when the last piece is missing', first === 'file,pieces gone', first);
  first = await order(3e6);
  check('no room for both: the pieces make way', first === 'pieces gone,file', first);
  first = await order(2e6);
  check('no room for the file in any case: the pieces stay', first === 'file,pieces gone', first);
  check('nothing was logged as an error', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
  ctx = await newCtx();
  const noFiles = () => { // as Safari does it in a private tab
    window.__refused = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v, ...k) {
      if (!Object.values(v).some((x) => x instanceof Blob)) return put.call(this, v, ...k);
      if (this.name !== 'media') window.__refused++;
      throw new DOMException('Failed to store record in an IDBObjectStore: BlobURLs are not yet supported.', 'DataCloneError');
    };
  };
  page = await appPage(ctx, noFiles);
  await setMode(page, 'video');
  length = await recordFor(page, 3);
  const cut = length();
  const asked = await page.evaluate(() => window.__refused);
  await crash(page);
  page = await appPage(ctx, noFiles);
  const back = await recovered(page);
  p = await probe(page, [MARK.red]);
  r = (await records(page))[0] || {};
  check('files are refused: the recording comes back from its bytes, with its picture', back && r.thumb > 500 && p.duration > cut - 3.5 && color.isRed(p.px[0]), JSON.stringify({ back, r, d: p.duration, cut }));
  check('a file was offered once, not with every piece', asked === 1, asked + ' times');
  check('its pieces are deleted', await nothingLeft(page), JSON.stringify(await left(page)));
  await ctx.close();
  }

  if (part('webm')) {
  // -------------------------------------------------------------------------------------------
  console.log('T199 a browser that records WebM, and Cinematic');
  ctx = await newCtx();
  page = await appPage(ctx, () => { const ok = MediaRecorder.isTypeSupported; MediaRecorder.isTypeSupported = (t) => !/mp4/.test(t) && ok.call(MediaRecorder, t); });
  await setMode(page, 'cinematic');
  await page.waitForFunction(() => !document.getElementById('fx').hidden, null, { timeout: 25000 });
  length = await recordFor(page, 3);
  const webm = length();
  await crash(page);
  page = await appPage(ctx);
  check('the user is told', await recovered(page));
  r = (await records(page))[0] || {};
  p = await probe(page);
  check('it is back, as Cinematic, and plays', r.mode === 'cinematic' && r.mime === 'video/webm' && p.w > 0 && p.duration > webm - 2.6 && Math.abs(r.duration - webm) < 2, JSON.stringify({ r, d: p.duration, webm }));
  await setMode(page, 'photo');
  await ctx.close();
  }

  // -------------------------------------------------------------------------------------------
  if (part('webkit')) {
    console.log('T19w the database of WebKit, the engine of Safari (it has no recorder here: the pieces come from the test)');
    const { webkit } = await import('playwright-core');
    const profile = fs.mkdtempSync(path.join(OUT, 'webkit-'));
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
    const wk = await webkit.launch({ headless: true }).catch(() => null);
    if (!wk) console.log('  skipped: it is not installed (npx playwright-core install webkit)');
    const { file, ends } = fragmented(6, 30, 3000);
    const cutOff = file.subarray(0, file.length - 4000).toString('base64'); // in the middle of the last fragment
    const good = createHash('sha256').update(file.subarray(0, ends[4])).digest('hex');
    // Only what was recorded is compared: a tidied file has a new header before it.
    const content = (page) => page.evaluate(async (length) => {
      const r = (await window.__cam.store.all())[0];
      if (!r) return 'nothing';
      const read = (b) => b.arrayBuffer().catch((e) => e.name);
      const film = await read(r.blob);
      const picture = r.thumb ? await read(r.thumb) : 'none';
      const sum = film.byteLength ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', film.slice(-length)))].map((x) => x.toString(16).padStart(2, '0')).join('') : film;
      return sum + ' ' + r.duration + ' s, picture ' + (picture.byteLength ? picture.byteLength > 300 : picture);
    }, ends[4]).catch((e) => e.message.split('\n')[0]);
    for (const [where, kept, open] of wk ? [['a private tab', 'as bytes', () => wk.newContext(phone)], ['a normal tab', 'as files', () => webkit.launchPersistentContext(profile, { headless: true, ...phone })]] : []) {
      ctx = await open();
      await ctx.addInitScript({ path: path.join(TEST, 'webkit-shim.js') });
      page = await appPage(ctx);
      const wrote = await page.evaluate(async (film) => {
        const bytes = Uint8Array.from(atob(film), (c) => c.charCodeAt(0));
        const c = document.createElement('canvas');
        c.width = c.height = 80;
        c.getContext('2d').fillRect(0, 0, 40, 40);
        const thumb = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
        const t = (window.__take = new window.__cam.rescue.Take({ created: Date.now() - 6000, thumb, w: 720, h: 1280 }));
        for (let i = 0; i < bytes.length; i += 100000) { t.add(new Blob([bytes.slice(i, i + 100000)], { type: 'video/mp4' })); await new Promise((r) => setTimeout(r, 50)); }
        for (let i = 0; i < 60 && t.queue && t.queue.length; i++) await new Promise((r) => setTimeout(r, 100));
        return { all: t.count === Math.ceil(bytes.length / 100000), how: t.asBytes ? 'as bytes' : 'as files', slowest: Math.round(t.slowest) };
      }, cutOff);
      check(where + ': every piece is written ' + kept, wrote.all && wrote.how === kept, JSON.stringify(wrote));
      await page.close();
      page = await appPage(ctx);
      const told = await recovered(page);
      await waitIdle(page); await page.waitForTimeout(500); // time enough to delete the pieces too early
      let now = await content(page);
      check('... and they come back as one file, cut after the last complete fragment', told && now === good + ' 5 s, picture true', told + ' ' + now);
      await page.close();
      page = await appPage(ctx);
      const gone = await nothingLeft(page);
      now = await content(page);
      check('... which is whole after the next start, without its pieces', gone && now === good + ' 5 s, picture true', gone + ' ' + now);
      await ctx.close();
    }
    if (wk) await wk.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
} finally {
  if (browser) await browser.close();
  stopServer();
}
const s = summary();
console.log(`\n${s.passes} passed, ${s.failures} failed`);
process.exit(s.failures ? 1 : 0);
