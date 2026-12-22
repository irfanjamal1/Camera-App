// A small stand-in for IndexedDB, for tests in Node: one transaction at a time, in order, with faults on demand.
export const fault = {
  dead: false, // nothing answers any more
  put: () => null, // (row) => the error with which it is refused
  ms: () => 0, // (operation, row) => how long it takes
};
const rows = new Map(); // what is on the disk: uid -> row
export const disk = rows;

let queue = [];
let current = null;
function next() {
  current = queue.shift() || null;
  if (current) setTimeout(current.step, 0);
}

function transaction() {
  const ops = [];
  const t = { error: null };
  const op = (name, fn, row) => {
    const req = { result: undefined };
    ops.push({ req, fn, ms: fault.ms(name, row) });
    return req;
  };
  t.step = () => {
    if (fault.dead) return;
    const o = ops.shift();
    if (!o) {
      t.oncomplete();
      next();
      return;
    }
    setTimeout(() => {
      if (fault.dead) return;
      try {
        o.req.result = o.fn();
      } catch (e) {
        t.error = e;
        t.onabort();
        next();
        return;
      }
      if (o.req.onsuccess) o.req.onsuccess();
      t.step();
    }, o.ms);
  };
  const sorted = () => [...rows.keys()].sort();
  t.objectStore = () => ({
    put: (v) => op('put', () => { const e = fault.put(v); if (e) throw e; rows.set(v.uid, { ...v }); }, v),
    get: (k) => op('get', () => rows.get(k) && { ...rows.get(k) }),
    getAll: () => op('getAll', () => sorted().map((k) => ({ ...rows.get(k) }))),
    getAllKeys: () => op('getAllKeys', sorted),
    count: () => op('count', () => rows.size),
    clear: () => op('clear', () => rows.clear()),
    delete: (k) => op('delete', () => { for (const uid of sorted()) if (k.below ? uid < k.below : uid === k) rows.delete(uid); }),
    openCursor(_, direction) {
      const req = { result: null };
      let keys = null;
      const go = () => ops.push({ req, ms: 0, fn: () => { keys = keys || (direction === 'prev' ? sorted().reverse() : sorted()); const k = keys.shift(); return k === undefined ? null : { value: { ...rows.get(k) }, delete: () => rows.delete(k), continue: go }; } });
      go();
      return req;
    },
  });
  if (!fault.dead) {
    queue.push(t);
    if (!current) next();
  }
  return t;
}

/** The app is closed: what was still waiting is lost. */
export function closed() {
  queue = [];
  current = null;
  fault.dead = false;
}

globalThis.IDBKeyRange = { upperBound: (below) => ({ below }) };
globalThis.indexedDB = {
  open() {
    const req = {};
    setTimeout(() => {
      if (fault.dead) return;
      req.result = { objectStoreNames: { contains: () => true }, transaction, close() {} };
      req.onsuccess();
    }, 0);
    return req;
  },
};
