// Temporary on-device gallery store. Nothing here ever touches the network.
//
// Design rule: capturing must never wait for the disk.
//
//  * add() is synchronous. The capture is available to the app (gallery, Save to Photos) the moment
//    it exists, held in memory, and is written to IndexedDB behind the scenes.
//  * Every disk operation is time-boxed. If the database does not answer (another tab holding it,
//    iOS dropping the connection, a full disk) the app carries on from memory and says so, instead of
//    waiting. When the disk answers again, what was kept in memory is written out.
//  * The database is opened WITHOUT a version number and is never upgraded. A version upgrade waits
//    for every other tab that has the database open, forever if that tab never lets go, and that is
//    exactly how the previous version of this app could hang. A schema change gets a new database name.
//
// Record: { uid, id (= uid), type: 'image' | 'video', blob, thumb, created, w, h, duration, mode, size }
// uid starts with the capture time, so uid order is capture order.

import { log, errText } from './util.js';

const DB_NAME = 'camera-roll';
const LEGACY_DB = 'camera-app'; // databases of versions 1 and 2 of the app
const STORE = 'media';

/** Captures that were never saved are removed after this long. */
export const TTL_MS = 24 * 60 * 60 * 1000;

/** Time limits (ms). Exported so tests can shorten them. */
export const LIMITS = { open: 2500, read: 2500, write: 10000, writePerMB: 100 };

const state = {
  mode: 'starting', // 'starting' | 'disk' | 'memory'
  reason: '', // why we are in memory mode
  openMs: null,
  lastWriteMs: null,
  failures: 0,
  noticed: false,
};

const live = new Map(); // uid -> record held in memory (being written, or could not be written)
const gone = new Set(); // uids deleted while their write was still in flight
let db = null;
let opening = null;
let hooks = {
  onChange() {},
  /** @param {string} _message */
  onNotice(_message) {},
};
let writeChain = Promise.resolve();
let pendingWrites = 0;
let uidSeq = 0;
let changeTimer = 0;

function changed() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    try {
      hooks.onChange();
    } catch (e) {
      log('store change hook', e);
    }
  }, 0);
}

function makeUid(created) {
  uidSeq = (uidSeq + 1) % 46656;
  const rand = Math.floor(Math.random() * 46656);
  return created.toString(36).padStart(9, '0') + '-' + uidSeq.toString(36).padStart(3, '0') + rand.toString(36).padStart(3, '0');
}

const timeoutError = (what) => Object.assign(new Error(what + ' did not respond'), { timeout: true });

// ---------------------------------------------------------------------------------------------
// Connection

function openDb() {
  if (db) return Promise.resolve(db);
  if (opening) return opening;
  const started = performance.now();
  const attempt = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME); // no version: never an upgrade of an existing database
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      // Only runs when the database is created for the first time.
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'uid' });
    };
    req.onsuccess = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) {
        d.close();
        reject(new Error('Local storage is damaged'));
        return;
      }
      // Never stand in the way of another tab, and notice when iOS drops the connection.
      d.onversionchange = () => {
        d.close();
        if (db === d) db = null;
      };
      d.onclose = () => {
        if (db === d) db = null;
        log('storage: connection closed by the system');
      };
      resolve(d);
    };
    req.onerror = () => reject(req.error || new Error('Could not open local storage'));
    req.onblocked = () => log('storage: open is waiting for another tab');
  });
  opening = new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(timeoutError('Local storage'));
    }, LIMITS.open);
    attempt.then(
      (d) => {
        clearTimeout(timer);
        db = d;
        state.openMs = Math.round(performance.now() - started);
        if (late) recover('opened late (' + state.openMs + ' ms)');
        else resolve(d);
      },
      (e) => {
        clearTimeout(timer);
        if (!late) reject(e);
        else log('storage: open failed after the time limit', e);
      }
    );
  }).finally(() => {
    opening = null;
  });
  return opening;
}

/** One time-boxed transaction. work(store) may return a request whose result becomes the value. */
function txOnce(mode, work, ms) {
  return openDb().then(
    (d) =>
      new Promise((resolve, reject) => {
        let t;
        let req;
        let done = false;
        let timedOut = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          timedOut = true;
          reject(timeoutError('Local storage'));
        }, ms);
        const finish = (fn, v) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          fn(v);
        };
        try {
          t = d.transaction(STORE, mode);
          req = work(t.objectStore(STORE));
        } catch (e) {
          // Typically "connection lost": drop it so the next call opens a fresh one.
          if (db === d) db = null;
          try {
            d.close();
          } catch {
            /* already closed */
          }
          finish(reject, Object.assign(e instanceof Error ? e : new Error(String(e)), { stale: true }));
          return;
        }
        t.oncomplete = () => {
          if (timedOut) recover('a slow operation finished');
          else finish(resolve, req ? req.result : undefined);
        };
        t.onabort = t.onerror = () => finish(reject, t.error || (req && req.error) || new Error('Storage error'));
      })
  );
}

/** A transaction with one retry on a dropped connection. */
async function tx(mode, work, ms) {
  try {
    return await txOnce(mode, work, ms);
  } catch (e) {
    if (!e || !e.stale) throw e;
    log('storage: reconnecting', e);
    return txOnce(mode, work, ms);
  }
}

function toMemory(reason) {
  if (state.mode === 'memory') return;
  state.mode = 'memory';
  state.reason = reason;
  log('storage: keeping captures in memory', reason);
  changed();
}

/** The disk answered after all: write out whatever was kept in memory. */
function recover(why) {
  if (state.mode === 'disk' && ![...live.values()].some((r) => r.memOnly && !r.writing)) return;
  log('storage: disk available', why || '');
  state.mode = 'disk';
  state.reason = '';
  state.failures = 0;
  for (const rec of live.values()) if (rec.memOnly && !rec.writing) queueWrite(rec);
  changed();
}

// ---------------------------------------------------------------------------------------------
// Write-behind

const pack = (r) => ({
  uid: r.uid,
  type: r.type,
  blob: r.blob,
  thumb: r.thumb || null,
  created: r.created,
  w: r.w || 0,
  h: r.h || 0,
  duration: r.duration || 0,
  mode: r.mode || (r.type === 'video' ? 'video' : 'photo'),
  size: r.size || (r.blob ? r.blob.size : 0),
});

function queueWrite(rec) {
  rec.writing = true;
  pendingWrites++;
  writeChain = writeChain
    .then(() => writeOne(rec))
    .catch((e) => log('storage: write', e))
    .finally(() => {
      rec.writing = false;
      pendingWrites--;
      changed();
    });
}

async function writeOne(rec) {
  if (gone.has(rec.uid)) {
    gone.delete(rec.uid);
    live.delete(rec.uid);
    return;
  }
  if (state.mode === 'memory') {
    rec.memOnly = true;
    return;
  }
  const t0 = performance.now();
  const ms = LIMITS.write + Math.round(((rec.size || 0) / 1048576) * LIMITS.writePerMB);
  try {
    await tx('readwrite', (s) => s.put(pack(rec)), ms);
    state.lastWriteMs = Math.round(performance.now() - t0);
    state.failures = 0;
    if (state.mode === 'starting') state.mode = 'disk';
    rec.memOnly = false;
    live.delete(rec.uid);
    if (gone.has(rec.uid)) {
      gone.delete(rec.uid);
      await tx('readwrite', (s) => s.delete(rec.uid), LIMITS.read).catch((e) => log('storage: delete', e));
    }
  } catch (e) {
    rec.memOnly = true;
    state.failures++;
    log('storage: could not write a capture to disk', e);
    if (e && e.name === 'QuotaExceededError') {
      hooks.onNotice('Storage is full. New captures are kept only until the app closes: save or delete some.');
      toMemory('storage full');
    } else if ((e && e.timeout) || state.failures >= 2) toMemory(errText(e));
  }
}

function notifyMemory() {
  if (state.noticed) return;
  state.noticed = true;
  hooks.onNotice('Storage is not responding, so captures are kept in memory until the app closes. Save the ones you want now.');
}

// ---------------------------------------------------------------------------------------------
// Public API

/**
 * Start the store. Returns at once; the database opens in the background.
 * @param {{onChange?: () => void, onNotice?: (message: string) => void}} h
 */
export function init(h = {}) {
  hooks = { ...hooks, ...h };
  openDb().then(
    () => {
      if (state.mode === 'starting') state.mode = 'disk';
      log('storage: disk ready in ' + state.openMs + ' ms');
      changed();
      sweep().catch((e) => log('storage: sweep', e));
      importLegacy().catch((e) => log('storage: legacy import', e));
    },
    (e) => toMemory(errText(e))
  );
}

/**
 * Add a capture. Synchronous: it is usable immediately and written to disk in the background.
 * @param {object} record  @param {string} [uid] fixed key (used when re-importing, so a repeat overwrites)
 */
export function add(record, uid) {
  const created = Math.floor(record.created || Date.now());
  const rec = { ...record, created, uid: uid || makeUid(created) };
  rec.id = rec.uid;
  if (!rec.size && rec.blob) rec.size = rec.blob.size;
  live.set(rec.uid, rec);
  if (state.mode === 'memory') {
    rec.memOnly = true;
    notifyMemory();
  } else queueWrite(rec);
  changed();
  return rec;
}

/** All captures, newest first. Blobs are handles; their bytes are only read when used. */
export async function all() {
  let disk = [];
  if (state.mode !== 'memory') {
    try {
      disk = (await tx('readonly', (s) => s.getAll(), LIMITS.read)) || [];
      if (state.mode === 'starting') state.mode = 'disk';
    } catch (e) {
      log('storage: read', e);
      toMemory(errText(e));
    }
  }
  const out = new Map();
  for (const r of disk) {
    if (gone.has(r.uid)) continue;
    r.id = r.uid;
    out.set(r.uid, r);
  }
  for (const r of live.values()) if (!gone.has(r.uid) && !out.has(r.uid)) out.set(r.uid, r);
  return [...out.values()].sort((a, b) => b.created - a.created || (a.uid < b.uid ? 1 : -1));
}

export async function get(uid) {
  const mem = live.get(uid);
  if (mem && !gone.has(uid)) return mem;
  if (state.mode === 'memory' || gone.has(uid)) return null;
  try {
    const r = await tx('readonly', (s) => s.get(uid), LIMITS.read);
    if (r) r.id = r.uid;
    return r || null;
  } catch (e) {
    log('storage: get', e);
    return null;
  }
}

export async function del(uid) {
  const rec = live.get(uid);
  if (rec) {
    live.delete(uid);
    if (rec.writing) gone.add(uid); // removed from disk as soon as its write lands
  }
  if (state.mode !== 'memory') {
    try {
      await tx('readwrite', (s) => s.delete(uid), LIMITS.read);
    } catch (e) {
      log('storage: delete', e);
      if (!rec) throw e;
    }
  }
  changed();
}

export async function clear() {
  for (const rec of live.values()) if (rec.writing) gone.add(rec.uid);
  live.clear();
  if (state.mode !== 'memory') await tx('readwrite', (s) => s.clear(), LIMITS.read);
  changed();
}

export async function count() {
  const mem = () => {
    let n = 0;
    for (const r of live.values()) if (!gone.has(r.uid)) n++;
    return n;
  };
  if (state.mode === 'memory') return mem();
  try {
    // Keys, not a plain count: a capture can briefly be both in memory and on disk, and counts once.
    const keys = (await tx('readonly', (s) => s.getAllKeys(), LIMITS.read)) || [];
    const seen = new Set();
    for (const k of keys) if (!gone.has(k)) seen.add(k);
    for (const r of live.values()) if (!gone.has(r.uid)) seen.add(r.uid);
    return seen.size;
  } catch (e) {
    log('storage: count', e);
    toMemory(errText(e));
    return mem();
  }
}

/** Newest capture (for the gallery button). */
export async function latest() {
  let best = null;
  for (const r of live.values()) if (!gone.has(r.uid) && (!best || r.uid > best.uid)) best = r;
  if (state.mode === 'memory') return best;
  try {
    const r = await tx(
      'readonly',
      (s) => {
        const req = s.openCursor(null, 'prev');
        const box = { result: null };
        req.onsuccess = () => {
          box.result = req.result ? req.result.value : null;
        };
        return box;
      },
      LIMITS.read
    );
    if (r && !gone.has(r.uid) && (!best || r.uid > best.uid)) {
      r.id = r.uid;
      best = r;
    }
  } catch (e) {
    log('storage: latest', e);
    toMemory(errText(e));
  }
  return best;
}

/** Delete everything older than the TTL. Returns how many were removed. */
export async function sweep(now = Date.now()) {
  let n = 0;
  for (const r of [...live.values()]) {
    if (now - r.created > TTL_MS) {
      live.delete(r.uid);
      if (r.writing) gone.add(r.uid);
      n++;
    }
  }
  if (state.mode !== 'memory') {
    await tx(
      'readwrite',
      (s) => {
        const req = s.openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          if (now - c.value.created > TTL_MS) {
            c.delete();
            n++;
          }
          c.continue();
        };
        return null;
      },
      LIMITS.read
    );
  }
  if (n) changed();
  return n;
}

/** Try the disk again (called when the app returns to the foreground and when the gallery opens). */
export function retry() {
  if (state.mode !== 'memory') return;
  tx('readonly', (s) => s.count(), LIMITS.read).then(
    () => recover('answered on retry'),
    () => {}
  );
}

/** Resolves when nothing is waiting to be written. */
export function settled() {
  return writeChain.then(() => (pendingWrites ? settled() : undefined));
}

export function status() {
  let memOnly = 0;
  for (const r of live.values()) if (r.memOnly) memOnly++;
  return { mode: state.mode, reason: state.reason, openMs: state.openMs, lastWriteMs: state.lastWriteMs, pendingWrites, inMemory: live.size, memOnly };
}

export async function usage() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      return { used: e.usage ?? null, quota: e.quota ?? null };
    }
  } catch {
    /* not available */
  }
  return { used: null, quota: null };
}

/** Ask the browser not to evict our data under storage pressure (best effort). */
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch {
    /* ignore */
  }
  return false;
}

export const thumbOf = (rec) => rec.thumb || rec.poster || (rec.type === 'image' ? rec.blob : null);

// ---------------------------------------------------------------------------------------------
// Captures left in the database of earlier versions

function legacyTx(old, mode, work) {
  return new Promise((resolve, reject) => {
    let req;
    let t;
    try {
      t = old.transaction('media', mode);
      req = work(t.objectStore('media'));
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onabort = t.onerror = () => reject(t.error || new Error('Storage error'));
  });
}

/**
 * Bring over captures made with versions 1 and 2. Best effort and never awaited by anything else:
 * if another tab keeps that database busy, this simply waits its turn.
 */
async function importLegacy() {
  if (typeof indexedDB.databases !== 'function') return;
  const names = await indexedDB.databases();
  if (!names.some((d) => d.name === LEGACY_DB)) return;
  const old = await new Promise((resolve, reject) => {
    const req = indexedDB.open(LEGACY_DB); // no version: no upgrade, no blocking
    req.onupgradeneeded = () => {
      try {
        req.transaction.abort(); // it did not exist after all: do not create it
      } catch {
        /* ignore */
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open the previous gallery'));
  });
  try {
    old.onversionchange = () => old.close();
    if (!old.objectStoreNames.contains('media')) return;
    const items = (await legacyTx(old, 'readonly', (s) => s.getAll())) || [];
    if (!items.length) return;
    const now = Date.now();
    const moved = [];
    for (const i of items) {
      if (!i || !i.blob || !i.created || now - i.created > TTL_MS) continue;
      const video = i.type === 'video';
      const created = Math.floor(i.created);
      // A key derived from the old record, so importing the same capture twice cannot duplicate it.
      const uid = created.toString(36).padStart(9, '0') + '-L' + String(i.id).padStart(6, '0');
      moved.push({
        key: i.id,
        rec: add(
          {
            type: video ? 'video' : 'image',
            blob: i.blob,
            thumb: i.thumb || i.poster || null,
            created,
            w: i.w || 0,
            h: i.h || 0,
            duration: i.duration || 0,
            mode: i.mode || (video ? 'video' : 'photo'),
            size: i.blob.size,
          },
          uid
        ),
      });
    }
    await settled();
    const safe = moved.filter((m) => !m.rec.memOnly && !live.has(m.rec.uid)).map((m) => m.key);
    const expired = items.filter((i) => i && (!i.created || now - i.created > TTL_MS)).map((i) => i.id);
    // Remove from the old database only what is safely in the new one (or has expired).
    await legacyTx(old, 'readwrite', (s) => {
      for (const k of [...safe, ...expired]) if (k != null) s.delete(k);
      return null;
    });
    log('storage: brought over ' + safe.length + ' capture(s) from the previous version');
  } finally {
    old.close();
  }
}
