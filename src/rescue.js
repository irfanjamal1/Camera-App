// Recordings survive a crash.
//
// While a recording runs, every piece the recorder hands over is also written to IndexedDB. Once the finished file is
// on disk in the gallery store, its pieces are deleted. Pieces that are still there at the next start belong to a
// recording that never got that far: the app crashed, was closed, or iOS took its memory. They are joined into one
// file, cut after the last complete fragment, and filed under the time of the recording. Only what the recorder had not
// handed over yet is lost: the last seconds.
//
//  * Recording never waits for the disk. The pieces are written behind it, in order. When the disk does not answer, the
//    recording goes on in memory, exactly as it would without this module.
//  * The rules of store.js hold here too: a time limit on every operation, a database without a version.
//  * A recording belongs to the page that makes it. That page holds a Web Lock with its name, and the browser lets go
//    of it when the page is gone. So another tab can tell a recording in progress from one that was left behind.
//  * Private tabs in Safari take no files into the database. There the bytes of the pieces are kept, up to a limit.
//
// Time-lapse and slo-mo are not covered: their own encoder (mp4.js) has no playable pieces to hand over.

import { log, perf, sleep, withTimeout } from './util.js';
import * as store from './store.js';
import { tidied } from './tidy.js';

const DB_NAME = 'camera-takes';
const PAGE = 200; // pieces read at a time
const ALIVE_MS = 60000; // without Web Locks: a recording whose last piece is younger than this may still be running

/** Time limits (ms) and the like. Exported so tests can change them. */
export const LIMITS = {
  open: 2500,
  read: 8000,
  write: 8000,
  lock: 1000,
  join: 120000,
  start: 1500, // the camera comes first
  again: 10000, // the disk did not answer at the start
  tries: 3, // a recording that takes the app down when it is brought back must not do so at every start
  blind: 400e6, // pieces of one recording, while nobody says how much room there is (iOS 15 and 16)
  unasked: 1e9, // the room to reckon with there: a site that wants more has to ask the user
  bytes: 40e6, // all pieces kept as bytes: the database of a private tab is in memory
};

let db = null;
let opening = null;
const filed = new Set(); // recordings that are in the gallery, but whose pieces are still there
let bytesOnly = false; // this browser has refused files, and has taken their bytes
let held = 0; // bytes kept that way

// ---------------------------------------------------------------------------------------------
// Disk

function openDb() {
  if (db) return Promise.resolve(db);
  if (opening) return opening;
  const attempt = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME); // no version: never an upgrade of an existing database
    req.onupgradeneeded = () => {
      // Only runs when the database is created for the first time.
      req.result.createObjectStore('takes', { keyPath: 'uid' }); // what the gallery needs to know about a recording
      req.result.createObjectStore('pieces'); // key: [uid of the recording, number of the piece]
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => {
        d.close();
        if (db === d) db = null;
      };
      d.onclose = () => {
        if (db === d) db = null;
      };
      db = d;
      resolve(d);
    };
    req.onerror = () => reject(req.error || new Error('Could not open the storage for recordings'));
  });
  opening = withTimeout(attempt, LIMITS.open, 'Opening the storage for recordings').finally(() => (opening = null));
  return opening;
}

/** One transaction with a time limit. work(takes, pieces) may return a request whose result becomes the value. */
async function tx(mode, work, ms) {
  const d = await openDb();
  const done = new Promise((resolve, reject) => {
    let t;
    let req;
    try {
      t = d.transaction(['takes', 'pieces'], mode);
      req = work(t.objectStore('takes'), t.objectStore('pieces'));
    } catch (e) {
      // Typically "connection lost": drop it so the next call opens a fresh one.
      if (db === d) db = null;
      try {
        if (t) t.abort();
        d.close();
      } catch {
        /* already gone */
      }
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onabort = () => reject(t.error || new Error('Storage error')); // every failed request ends here, with its reason
  });
  return withTimeout(done, ms, 'Storage for recordings');
}

const erase = (uid) =>
  tx(
    'readwrite',
    (takes, pieces) => {
      takes.delete(uid);
      pieces.delete(IDBKeyRange.bound([uid], [uid, []]));
    },
    LIMITS.write
  );

const toBytes = async (file) => file && { bytes: await file.arrayBuffer(), type: file.type };
const toFile = (x) => (x && !(x instanceof Blob) ? new Blob([x.bytes], { type: x.type }) : x);
const copied = async (x) => (x instanceof Blob ? toFile(await toBytes(x)) : x);

/**
 * Hold the name of a recording for as long as this page lives, or until free() is called.
 * got: true = it is ours, false = another page has it, null = this browser cannot say.
 */
function hold(uid) {
  let free;
  const kept = new Promise((r) => (free = r));
  const got = new Promise((resolve) => {
    if (!navigator.locks) return resolve(null);
    navigator.locks
      .request(DB_NAME + '/' + uid, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? kept : undefined;
      })
      .catch(() => resolve(null));
  });
  return { got: withTimeout(got, LIMITS.lock, 'Lock').catch(() => null), free };
}

// ---------------------------------------------------------------------------------------------
// While recording

/** A recording in the making. */
export class Take {
  /** @param {{mode?: string, created?: number, thumb?: Blob | null, w?: number, h?: number}} about what the gallery shows of it */
  constructor({ mode = 'video', created = Date.now(), thumb = null, w = 0, h = 0 } = {}) {
    // Also its key in the gallery, so that one recording can never be there twice.
    this.uid = created.toString(36).padStart(9, '0') + '-R' + Math.random().toString(36).slice(2, 8);
    this.info = { uid: this.uid, mode, created, thumb, w, h, began: Date.now(), type: '' };
    this.queue = []; // pieces not on disk yet; null when nothing more is to be written
    this.count = 0; // pieces on disk
    this.bytes = 0;
    this.asBytes = bytesOnly;
    this.held = 0;
    this.fails = 0;
    this.slowest = 0;
    this.running = null;
    this.touched = false; // something may be on disk
    this.lock = hold(this.uid);
    store.usage().then((u) => (this.room = u.quota ? u.quota - u.used : 0));
  }

  /** The next piece. Never waits, never throws. */
  add(blob) {
    if (!this.queue) return;
    if (!this.info.type) this.info.type = (blob.type || 'video/mp4').split(';')[0];
    this.bytes += blob.size;
    if (!this.room && this.bytes > LIMITS.blind) {
      this.queue = null; // what is on disk stays: better the beginning than nothing
      return;
    }
    this.queue.push({ blob, at: Date.now() });
    if (!this.running) this.running = this._write().finally(() => (this.running = null));
  }

  async _write() {
    await this.lock.got;
    while (this.queue && this.queue.length) {
      const batch = this.queue.slice(0, 20);
      try {
        const t0 = performance.now();
        await this._put(batch);
        this.slowest = Math.max(this.slowest, performance.now() - t0);
        this.count += batch.length;
        this.fails = 0;
        if (this.queue) this.queue.splice(0, batch.length);
      } catch (e) {
        const refused = store.refusesFiles(e);
        if (refused && !this.asBytes) {
          this.asBytes = true;
          continue;
        }
        // The pieces stay in line and go with the next one: iOS drops connections and aborts transactions now and then.
        // A full disk, or one that takes neither files nor bytes, does not get better by asking again.
        log('rescue: a piece was not written', e);
        if (refused || (e && /^(QuotaExceeded|DataClone)Error$/.test(e.name)) || ++this.fails >= 3) this.queue = null;
        return;
      }
    }
  }

  async _put(batch) {
    let { info } = this;
    let size = 0;
    if (this.asBytes) {
      for (const p of batch) size += p.blob.size;
      if (held + size > LIMITS.bytes) throw new DOMException('as much as may be kept as bytes', 'QuotaExceededError');
      const read = Promise.all([toBytes(info.thumb), ...batch.map(async (p) => ({ ...p, blob: await toBytes(p.blob) }))]);
      const [thumb, ...rows] = await withTimeout(read, LIMITS.read, 'Reading a piece');
      info = { ...info, thumb };
      batch = rows;
    }
    await tx(
      'readwrite',
      (takes, pieces) => {
        this.touched = true;
        if (!this.count) takes.put(info);
        batch.forEach((p, i) => pieces.put(p, [this.uid, this.count + i]));
      },
      LIMITS.write
    );
    this.held += size;
    held += size;
    if (size && !bytesOnly) log('rescue: files are refused here, keeping bytes instead');
    if (size) bytesOnly = true;
  }
}

/** Delete the pieces of a recording. */
async function drop(take) {
  take.queue = null;
  await take.running;
  if (take.touched) await erase(take.uid);
  take.touched = false;
  held -= take.held || 0;
  take.held = 0;
  filed.delete(take);
  take.lock.free();
}

/**
 * Put a finished recording into the gallery. Its pieces go as soon as the file is on disk.
 * @param {Take | undefined} take undefined for clips that did not come from the recorder
 * @param {object} record as for store.add()
 */
export async function file(take, record) {
  if (!take) return store.add(record);
  perf('rescue', { pieces: take.count, slowest: take.slowest });
  // Until the file is on disk the pieces are the only safe copy. They make way beforehand only where the file does not fit
  // beside them, but does fit without them.
  const need = record.blob.size * 1.1;
  const room = take.room || LIMITS.unasked;
  if (room - take.bytes < need && need < room) {
    await Promise.race([drop(take).catch((e) => log('rescue: making room', e)), sleep(1500)]);
  }
  const rec = store.add(record, take.uid);
  filed.add(take);
  return rec;
}

let cleared = 0; // when "Delete all" was tapped
let wiping = false; // ... and it is not done yet
let running = false;
let again = false;

/** To be called on every change in the gallery store: lets go of pieces that are not needed any more. */
export async function review() {
  again = filed.size > 0 || wiping;
  if (running) return; // it goes round once more
  running = true;
  while (again) {
    again = false;
    if (wiping) await wipeRest().catch((e) => log('rescue: not everything is deleted yet', e)); // the next change tries again
    for (const take of filed) {
      await check(take).catch((e) => {
        if (!take.stuck) log('rescue: pieces not deleted', e); // the next change tries again, and so does the next start
        take.stuck = true;
      });
    }
  }
  running = false;
}

async function check(take) {
  const rec = await store.get(take.uid); // null: the user has deleted it
  if (rec && (rec.writing || rec.memOnly)) {
    // The pieces are the only copy on disk. One that was brought back and found no room there may be tried again next time.
    if (!rec.writing && take.before) {
      await tx('readwrite', (takes) => void takes.put(take.before), LIMITS.write);
      take.before = null;
    }
    return;
  }
  // One that was brought back keeps its pieces until the next start. For as long as this page lives, WebKit reads it from them,
  // also when the gallery hands it out afresh (BlobRegistryImpl.cpp, registerBlobURLOptionallyFileBacked).
  if (rec && take.fromFiles) return;
  await drop(take);
}

// ---------------------------------------------------------------------------------------------
// At the next start

/**
 * Bring back recordings that never reached the gallery. Runs in the background, a moment after the start.
 * @param {{onFound: (count: number) => void}} hooks
 */
export function start(hooks) {
  const look = (more) =>
    recover().then(
      (n) => n && hooks.onFound(n),
      (e) => {
        log('rescue: could not look for recordings', e);
        if (more) setTimeout(look, LIMITS.again, more - 1);
      }
    );
  setTimeout(look, LIMITS.start, 2);
}

async function recover() {
  const t0 = performance.now();
  const list = await tx('readonly', (takes) => takes.getAll(), LIMITS.read);
  // The gallery may have the whole file of a recording already. While it cannot say so, nothing is put in its place.
  if (list.length) await store.count();
  if (list.length && store.status().mode !== 'disk') throw new Error('the gallery does not answer');
  let n = 0;
  for (const info of list) {
    const take = { uid: info.uid, lock: hold(info.uid), touched: true };
    const ours = await take.lock.got;
    if (ours === false) continue; // another tab is recording it right now
    try {
      if (await bringBack(info, take, ours)) n++;
    } catch (e) {
      log('rescue: could not bring back a recording', e);
      take.lock.free();
    }
  }
  log('rescue: looked', { found: list.length, back: n, ms: Math.round(performance.now() - t0) });
  return n;
}

/** @returns {Promise<boolean>} true when the recording is in the gallery now */
async function bringBack(info, take, ours) {
  const expired = Date.now() - info.created > store.TTL_MS;
  if (expired || store.wasDeleted(info.uid) || (await store.has(info.uid))) {
    await drop(take); // the gallery has it, or the user has deleted it: only its pieces were not gone yet
    return false; // when the gallery cannot say, has() throws: an enhanced version there must not be overwritten
  }
  const tries = info.tries || 0;
  if (tries >= LIMITS.tries) throw new Error('given up after ' + tries + ' attempts');
  // The picture is copied into memory. Writing this row again makes WebKit delete the file behind it, and with a picture
  // that cannot be read the gallery could not store the recording either.
  const thumb = await withTimeout(copied(info.thumb), LIMITS.read, 'Reading the picture').catch((e) => (log('rescue: no picture', e), null));
  take.before = { ...info, thumb };
  await tx('readwrite', (takes) => void takes.put({ ...take.before, tries: tries + 1 }), LIMITS.write);
  const pieces = [];
  let page;
  do {
    page = await tx('readonly', (_, s) => s.getAll(IDBKeyRange.bound([info.uid, pieces.length], [info.uid, []]), PAGE), LIMITS.read);
    pieces.push(...page);
  } while (page.length === PAGE);
  const last = pieces.length ? pieces[pieces.length - 1].at : 0;
  if (!ours && Date.now() - last < ALIVE_MS) throw new Error('may still be running');
  take.fromFiles = pieces.some((p) => p.blob instanceof Blob); // see check()
  const made = await withTimeout(join(pieces.map((p) => toFile(p.blob)), info.type), LIMITS.join, 'Joining the pieces');
  const tidy = made && (await tidied(made.blob, { created: info.created, seconds: made.seconds })); // as every recording, see developVideo()
  if (!tidy || info.created < cleared) {
    await drop(take); // it ended before there was anything to play, or "Delete all" was faster
    return false;
  }
  const { blob } = tidy;
  const { created, mode, w, h } = info;
  const duration = Math.round(tidy.duration ?? (made.seconds || (last - info.began) / 1000));
  store.add({ type: 'video', blob, thumb: toFile(thumb), created, w, h, duration, mode, size: blob.size }, info.uid);
  log('rescue: brought back a recording', { pieces: pieces.length, seconds: duration, tidy: tidy.duration > 0, mb: +(blob.size / 1048576).toFixed(1) });
  filed.add(take);
  return true;
}

/**
 * One file from the pieces of a recording, or null when there is nothing to play. The pieces are put together by
 * reference. Only the header of each fragment is read, and the piece in which the last complete fragment ends.
 * @param {Blob[]} pieces  @param {string} type
 */
export async function join(pieces, type) {
  let blob = new Blob(pieces, { type });
  let seconds = 0;
  if (/mp4|quicktime/.test(type)) {
    let mp4;
    try {
      mp4 = await (await import('./mp4io.js')).readMp4(blob);
    } catch (e) {
      log('rescue: kept as it is', e);
      return blob.size ? { blob, seconds } : null;
    }
    if (!mp4.whole) return null;
    seconds = mp4.whole.seconds;
    if (mp4.whole.end < blob.size) {
      const keep = [];
      let left = mp4.whole.end;
      for (const p of pieces) {
        // The cut piece is copied: WebKit writes a slice to IndexedDB with everything around it.
        if (left < p.size) keep.push(new Blob([await p.slice(0, left).arrayBuffer()]));
        else keep.push(p);
        left -= p.size;
        if (left <= 0) break;
      }
      blob = new Blob(keep, { type });
    }
  }
  return blob.size < 800 ? null : { blob, seconds };
}

/** "Delete all" also means what could not be brought back so far. Recordings in progress stay, in any tab. */
export async function wipe() {
  cleared = Date.now();
  wiping = true;
  await review();
}

async function wipeRest() {
  for (const uid of await tx('readonly', (takes) => takes.getAllKeys(), LIMITS.read)) {
    const lock = hold(uid); // what is in the gallery is ours already: check() sees that it was deleted
    try {
      if (await lock.got) await erase(uid);
    } finally {
      lock.free();
    }
  }
  wiping = false;
}
