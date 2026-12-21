// Local, on-device media store (IndexedDB). Nothing here ever touches the network.
//
// Record shape:
//   { id, type: 'image' | 'video', blob, thumb, created, w, h, duration, mode, size }
// Records written by v1 of the app ({ type, blob, poster, created, duration }) are still readable.

const DB_NAME = 'camera-app';
const DB_VERSION = 2;
const STORE = 'media';

/** Captures that were never saved are removed after this long. */
export const TTL_MS = 24 * 60 * 60 * 1000;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      const os = db.objectStoreNames.contains(STORE)
        ? req.transaction.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      if (!os.indexNames.contains('created')) os.createIndex('created', 'created');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Could not open local storage'));
    req.onblocked = () => reject(new Error('Local storage is busy in another tab'));
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function tx(mode, work) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        let result;
        let t;
        try {
          t = db.transaction(STORE, mode);
        } catch (e) {
          reject(e);
          return;
        }
        const req = work(t.objectStore(STORE));
        if (req) {
          req.onsuccess = () => {
            result = req.result;
          };
        }
        t.oncomplete = () => resolve(result);
        t.onabort = t.onerror = () => {
          const err = t.error || (req && req.error) || new Error('Storage error');
          if (err && err.name === 'QuotaExceededError') {
            reject(new Error('Storage is full. Save or delete some captures first.'));
          } else reject(err);
        };
      })
  );
}

export const add = (record) => tx('readwrite', (s) => s.add(record));
export const get = (id) => tx('readonly', (s) => s.get(id));
export const del = (id) => tx('readwrite', (s) => s.delete(id));
export const clear = () => tx('readwrite', (s) => s.clear());
export const count = () => tx('readonly', (s) => s.count());

/** All records, newest first. Blobs are handles; their bytes are only read when used. */
export async function all() {
  const items = (await tx('readonly', (s) => s.getAll())) || [];
  items.sort((a, b) => b.created - a.created || b.id - a.id);
  return items;
}

/** Newest record (for the gallery button thumbnail). */
export async function latest() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readonly');
    const req = t.objectStore(STORE).openCursor(null, 'prev');
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  });
}

/** Delete everything older than the TTL. Returns how many were removed. */
export async function sweep(now = Date.now()) {
  const items = await all();
  const old = items.filter((i) => now - i.created > TTL_MS);
  for (const i of old) await del(i.id);
  return old.length;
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
