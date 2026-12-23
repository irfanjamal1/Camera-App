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
// Record: { uid, id (= uid), type: 'image' | 'video', blob, thumb, created, w, h, duration, mode, size, original }
// uid starts with the capture time, so uid order is capture order. original is the file as it was recorded,
// kept while an enhanced version stands in its place.

import { log, errText } from './util.js';

const DB_NAME = 'camera-roll';
const LEGACY_DB = 'camera-app'; // databases of versions 1 and 2 of the app
const STORE = 'media';

/** Captures that were never saved are removed after this long. */
export const TTL_MS = 24 * 60 * 60 * 1000;

/** Time limits (ms). Exported so tests can shorten them. list: once the disk has begun to answer. */
export const LIMITS = { open: 2500, read: 2500, list: 15000, write: 10000, writePerMB: 100 };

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
const removed = new Set(); // uids deleted since the app started: a better version that comes late must not bring them back
const owed = new Set(); // those of them that may still be on the disk, because it did not answer
let wipes = 0; // how often everything was deleted
let known = new Map(); // uid -> what the disk held when it was last read, used while a long write keeps reads waiting
let listings = 0; // reads of everything that are running
let db = null;
let opening = null;
let hooks = {
  onChange() {},
  /** @param {string} _message */
  onNotice(_message) {},
  onClear() {},
};
let writeChain = Promise.resolve();
let wipedTo = ''; // 'Delete all' was asked while the disk did not answer: what has a smaller uid goes when it does
let wipedAtStart = ''; // the same, from the last time the app was open
const WIPED = 'cam.wiped'; // the same for the next start (local storage)
const OWED = 'cam.deleted'; // and what is in `owed`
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

const stamp = (ms) => ms.toString(36).padStart(9, '0');

function makeUid(created) {
  uidSeq = (uidSeq + 1) % 46656;
  const rand = Math.floor(Math.random() * 46656);
  return stamp(created) + '-' + uidSeq.toString(36).padStart(3, '0') + rand.toString(36).padStart(3, '0');
}

/** Deleted, but its row may still be on the disk for a moment, or until the disk answers again. */
const deleted = (uid) => gone.has(uid) || removed.has(uid) || uid < wipedTo;

/** For the pieces of a recording: was it deleted, now or when the app was last open? Then they must not bring it back. */
export const wasDeleted = (uid) => deleted(uid) || uid < wipedAtStart;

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

/** One time-boxed transaction. work(store, allow) may return a request whose result becomes the value. allow(ms): a new limit from now on. */
function txOnce(mode, work, ms) {
  return openDb().then(
    (d) =>
      new Promise((resolve, reject) => {
        let t;
        let req;
        let done = false;
        let timedOut = false;
        let timer;
        const allow = (ms) => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (done) return;
            done = true;
            timedOut = true;
            reject(timeoutError('Local storage'));
          }, ms);
        };
        allow(ms);
        const finish = (fn, v) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          fn(v);
        };
        try {
          t = d.transaction(STORE, mode);
          req = work(t.objectStore(STORE), allow);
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

/** WebKit takes no files into the database of a private tab: "Error preparing Blob/File data to be stored". */
export const refusesFiles = (e) => /blob|file data/i.test((e && e.message) || '');

/** A transaction with one retry: iOS drops connections, and aborts running transactions when it suspends the app. */
async function tx(mode, work, ms) {
  try {
    return await txOnce(mode, work, ms);
  } catch (e) {
    if (!e || e.timeout || e.name === 'QuotaExceededError' || refusesFiles(e)) throw e;
    log(e.stale ? 'storage: reconnecting' : 'storage: trying once more', e);
    return txOnce(mode, work, ms);
  }
}

/** A read that ran out of time because one of our own writes is still running says nothing about the disk. */
const justBusy = (e) => !!(e && e.timeout && pendingWrites && state.mode === 'disk');

/** Time limit for something small. It has to wait for a list that is being read, and with `write` it also waits for a write that is running. */
const patience = (write = false) => LIMITS.read + (listings ? LIMITS.list : 0) + (write && pendingWrites ? LIMITS.write : 0);

function toMemory(reason) {
  if (state.mode === 'memory') return;
  state.mode = 'memory';
  state.reason = reason;
  log('storage: keeping captures in memory', reason);
  changed();
}

/** Is there something the disk should have by now? */
const behind = () => !!wipedTo || owed.size > 0 || [...live.values()].some((r) => r.memOnly && !r.writing);

/** The disk answered after all: write out whatever was kept in memory. */
function recover(why) {
  if (state.mode === 'disk' && !behind()) return;
  log('storage: disk available', why || '');
  state.mode = 'disk';
  state.reason = '';
  state.failures = 0;
  catchUp();
  changed();
}

/** Tell the disk what it has missed: first what was deleted, then what was captured. */
function catchUp() {
  if (wipedTo) wipe();
  if (owed.size) {
    const uids = [...owed];
    tx('readwrite', (s) => uids.forEach((uid) => s.delete(uid)), LIMITS.write).then(
      () => owe(uids, false),
      (e) => log('storage: delete', e)
    );
  }
  writeOut();
}

function writeOut() {
  for (const rec of live.values()) if (rec.memOnly && !rec.writing) queueWrite(rec);
}

/** These are deleted, but the disk has not said so (yes), or it has now (no). Noted for the next start as well. */
function owe(uids, yes) {
  for (const uid of uids) yes ? owed.add(uid) : owed.delete(uid);
  note(OWED, owed.size ? JSON.stringify([...owed]) : '');
}

/** Carry out a 'Delete all' that the disk did not hear of. Until that has worked nothing of it is shown, see deleted(). */
function wipe() {
  const to = wipedTo;
  tx('readwrite', (s) => s.delete(IDBKeyRange.upperBound(to, true)), LIMITS.write).then(
    () => {
      if (wipedTo !== to) return; // asked once more meanwhile
      wipedTo = '';
      note(WIPED, '');
      writeOut();
    },
    (e) => log('storage: wipe', e)
  );
}

/** Remember something for the next start. */
function note(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* no local storage: then only this page knows */
  }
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
  original: r.original || null,
});

// Where files are refused, their bytes are not. Bytes are read together with their row, so only up to a size.
const FILES = ['blob', 'thumb', 'original'];
const AS_BYTES_MAX = 40e6;
let bytesOnly = false; // this browser has refused a file

async function save(rec, ms) {
  const small = rec.size + (rec.original ? rec.original.size : 0) <= AS_BYTES_MAX;
  if (!bytesOnly || !small) {
    try {
      return await tx('readwrite', (s) => s.put(pack(rec)), ms);
    } catch (e) {
      if (!small || !refusesFiles(e)) throw e;
    }
  }
  const row = pack(rec);
  for (const k of FILES) if (row[k]) row[k] = { bytes: await row[k].arrayBuffer(), type: row[k].type };
  await tx('readwrite', (s) => s.put(row), ms);
  if (!bytesOnly) log('storage: files are refused here, keeping bytes instead');
  bytesOnly = true;
}

/** A row as the app uses it. */
function unpack(r) {
  r.id = r.uid;
  for (const k of FILES) if (r[k] && !(r[k] instanceof Blob)) r[k] = new Blob([r[k].bytes], { type: r[k].type });
  return r;
}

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
  // Reads have to wait while a film is written. What they show meanwhile is read before.
  if (rec.type === 'video' && !bytesOnly && state.mode !== 'memory') await list();
  if (live.get(rec.uid) !== rec && !gone.has(rec.uid)) return; // replaced (the newer version has a write of its own) or removed
  if (gone.has(rec.uid)) {
    gone.delete(rec.uid);
    live.delete(rec.uid);
    return;
  }
  // A 'Delete all' that is still to be carried out would take an earlier capture along: that one is written after it.
  if (state.mode === 'memory' || rec.uid < wipedTo) {
    rec.memOnly = true;
    return;
  }
  const t0 = performance.now();
  const ms = LIMITS.write + Math.round((((rec.size || 0) + (rec.original ? rec.original.size : 0)) / 1048576) * LIMITS.writePerMB);
  try {
    await save(rec, ms);
    state.lastWriteMs = Math.round(performance.now() - t0);
    state.failures = 0;
    if (state.mode === 'starting') state.mode = 'disk';
    rec.memOnly = false;
    if (live.get(rec.uid) === rec) live.delete(rec.uid);
    for (const r of live.values()) if (r.memOnly && !r.refused && !r.writing) queueWrite(r); // the disk works: catch up
    if (gone.has(rec.uid)) {
      gone.delete(rec.uid);
      await tx('readwrite', (s) => s.delete(rec.uid), LIMITS.read).catch((e) => {
        log('storage: delete', e);
        owe([rec.uid], true);
      });
    }
  } catch (e) {
    rec.memOnly = true;
    log('storage: could not write a capture to disk', e);
    if (gone.has(rec.uid)) owe([rec.uid], true); // a write that ran out of time can still land after the delete
    const full = !!e && e.name === 'QuotaExceededError';
    // The disk answers, it only does not take this one. Everything else goes on as before; this one is tried again by retry().
    const refused = () => {
      const what = 'This ' + (rec.type === 'video' ? 'video' : 'photo');
      if (!rec.refused && !gone.has(rec.uid)) hooks.onNotice((full ? 'Storage is full. ' + what + ' is' : what + ' could not be stored and is') + ' kept only until the app closes: save it now.');
      rec.refused = true;
    };
    if (full || refusesFiles(e)) return refused();
    state.failures++;
    if (e && e.timeout) return toMemory(errText(e));
    if (state.failures < 2 && !rec.failed) {
      rec.failed = true;
      setTimeout(retry, LIMITS.read); // may have been a passing trouble; if not, the user has to know
      return;
    }
    // For a reason not known here. As long as the disk can be read, the captures on it stay in the gallery.
    await tx('readonly', (s) => s.count(), patience()).then(refused, () => toMemory(errText(e)));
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
 * @param {{onChange?: () => void, onNotice?: (message: string) => void, onClear?: () => void}} h
 */
export function init(h = {}) {
  hooks = { ...hooks, ...h };
  try {
    const time = Math.floor(Number(localStorage.getItem(WIPED)));
    if (time > 0) wipedAtStart = wipedTo = stamp(Math.min(time, Date.now()));
    for (const uid of JSON.parse(localStorage.getItem(OWED)) || []) if (typeof uid === 'string') removed.add(uid) && owed.add(uid);
  } catch {
    /* no local storage, or damaged */
  }
  openDb().then(
    () => {
      if (state.mode === 'starting') state.mode = 'disk';
      log('storage: disk ready in ' + state.openMs + ' ms');
      catchUp();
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
  removed.delete(rec.uid);
  if (owed.has(rec.uid)) owe([rec.uid], false);
  live.set(rec.uid, rec);
  if (state.mode === 'memory') {
    rec.memOnly = true;
    notifyMemory();
  } else queueWrite(rec);
  changed();
  return rec;
}

/**
 * Put an improved version in the place of a capture: same key, time and position in the gallery.
 * @param {string} uid  @param {object} changes for example { blob, thumb, w, h, original }
 * @returns {Promise<object | null>} the new record, or null when the capture is not there any more. Throws an error with the
 *          code 'unread' when the disk does not say at the moment: then nothing has changed, and it can be tried again
 */
export async function replace(uid, changes) {
  const before = wipes;
  let old = null;
  let why = null;
  try {
    old = await read(uid);
  } catch (e) {
    why = e;
  }
  if (removed.has(uid) || wipes !== before) return null; // deleted while the disk was read
  if (why) throw Object.assign(new Error('The capture could not be read: ' + errText(why)), { code: 'unread' });
  if (!old) return null;
  const rec = { ...old, ...changes, uid, id: uid, created: old.created, writing: false, memOnly: false };
  rec.size = rec.blob ? rec.blob.size : 0;
  live.set(uid, rec);
  if (state.mode === 'memory') rec.memOnly = true;
  else queueWrite(rec);
  changed();
  return rec;
}

/** Read everything on the disk. Once that has begun it may take its time: in a private tab each row carries its files. */
async function list() {
  const before = wipes;
  const ms = patience();
  let begun = false;
  listings++;
  try {
    const rows = await tx(
      'readonly',
      (s, allow) => {
        s.count().onsuccess = () => {
          begun = true;
          allow(LIMITS.list);
        };
        return s.getAll();
      },
      ms
    ).finally(() => listings--);
    if (wipes === before) known = new Map((rows || []).map((r) => [r.uid, unpack(r)]));
    if (state.mode === 'starting') state.mode = 'disk';
  } catch (e) {
    log('storage: read', e);
    if (!(begun && e && e.timeout) && !justBusy(e)) {
      toMemory(errText(e));
      return [];
    }
  }
  return [...known.values()];
}

/** All captures, newest first. Blobs are handles; their bytes are only read when used. */
export async function all() {
  const disk = state.mode === 'memory' ? [] : await list();
  const out = new Map();
  for (const r of disk) {
    if (!deleted(r.uid)) out.set(r.uid, r);
  }
  for (const r of live.values()) if (!gone.has(r.uid)) out.set(r.uid, r); // what is in memory is never older
  return [...out.values()].sort((a, b) => b.created - a.created || (a.uid < b.uid ? 1 : -1));
}

/** A capture as it is now, null when there is none. Throws when the disk does not say. */
async function read(uid) {
  const mem = live.get(uid);
  if (mem && !gone.has(uid)) return mem;
  if (deleted(uid)) return null;
  const r = await tx('readonly', (s) => s.get(uid), patience(true));
  if (state.mode === 'memory') recover('answered a read');
  return r ? unpack(r) : null;
}

export async function get(uid) {
  if (state.mode === 'memory' && !live.has(uid)) return null;
  try {
    return await read(uid);
  } catch (e) {
    log('storage: get', e);
    return null;
  }
}

/** Is there such a capture? Throws when the disk does not say. */
export const has = async (uid) => !!(await read(uid));

/** Remove a capture, or several at once. @param {string | string[]} uids */
export async function del(uids) {
  const list = [].concat(uids);
  let onDisk = false; // something that is only there, so it stays when the disk does not answer
  for (const uid of list) {
    removed.add(uid);
    const rec = live.get(uid);
    if (!rec) onDisk = true;
    else {
      live.delete(uid);
      if (rec.writing) gone.add(uid); // removed from disk as soon as its write lands
    }
  }
  if (state.mode !== 'memory') {
    try {
      await tx('readwrite', (s) => list.forEach((uid) => s.delete(uid)), patience(true) + 20 * list.length);
    } catch (e) {
      log('storage: delete', e);
      if (onDisk) {
        for (const uid of list) removed.delete(uid); // still there
        throw e;
      }
      owe(list, true);
    }
  } else {
    owe(list, true);
    retry();
  }
  changed();
}

export async function clear() {
  wipes++;
  for (const rec of live.values()) if (rec.writing) gone.add(rec.uid);
  live.clear();
  known.clear();
  hooks.onClear();
  if (state.mode === 'memory') {
    const now = Date.now();
    wipedTo = stamp(now);
    note(WIPED, String(now));
    retry();
  } else await tx('readwrite', (s) => s.clear(), patience(true));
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
    const keys = await tx('readonly', (s) => s.getAllKeys(), patience()).catch((e) => {
      if (!justBusy(e)) throw e;
      return [...known.keys()];
    });
    const seen = new Set();
    for (const k of keys) if (!deleted(k)) seen.add(k);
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
      patience()
    );
    if (r && !deleted(r.uid) && (!best || r.uid > best.uid)) {
      best = unpack(r);
    }
  } catch (e) {
    log('storage: latest', e);
    if (!justBusy(e)) toMemory(errText(e));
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
  if (state.mode !== 'memory' && !behind()) return;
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
