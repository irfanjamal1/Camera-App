import {
  __export
} from "./chunk-M4RFY3QP.js";

// src/util.js
var $ = (id) => document.getElementById(id);
var clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var even = (n) => Math.max(2, Math.round(n / 2) * 2);
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (k === "data") for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else if (k in node && k !== "list") node[k] = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec % 3600 / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return (h ? h + ":" : "") + mm + ":" + String(s).padStart(2, "0");
}
function fmtBytes(n) {
  if (!Number.isFinite(n)) return "?";
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " MB";
  return (n / 1073741824).toFixed(1) + " GB";
}
function withTimeout(promise, ms, label = "operation") {
  let t;
  const timeout = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(label + " timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}
function canvasToBlob(canvas, type = "image/jpeg", quality = 0.92) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Could not encode image")), type, quality);
    } catch (e) {
      reject(e);
    }
  });
}
function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function freeCanvas(c) {
  if (c) {
    c.width = 1;
    c.height = 1;
  }
}
var Queue = class {
  constructor() {
    this.tail = Promise.resolve();
  }
  run(fn) {
    const p = this.tail.then(fn, fn);
    this.tail = p.then(
      () => {
      },
      () => {
      }
    );
    return p;
  }
};
var LOG = [];
function log(...parts) {
  const line = (/* @__PURE__ */ new Date()).toISOString().slice(11, 19) + " " + parts.map((p) => {
    if (p instanceof Error) return p.name + ": " + p.message;
    if (typeof p === "object") {
      try {
        return JSON.stringify(p);
      } catch {
        return String(p);
      }
    }
    return String(p);
  }).join(" ");
  LOG.push(line);
  if (LOG.length > 150) LOG.shift();
  if (typeof console !== "undefined") console.debug("[cam]", line);
}
var getLog = () => LOG.slice();
function errText(e) {
  if (!e) return "Unknown error";
  if (typeof e === "string") return e;
  return e.message || e.name || String(e);
}
function nextFrame(video2, timeoutMs = 400) {
  return new Promise((resolve) => {
    let done = false;
    const finish2 = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    if (video2.requestVideoFrameCallback) video2.requestVideoFrameCallback(finish2);
    else requestAnimationFrame(() => requestAnimationFrame(finish2));
    setTimeout(finish2, timeoutMs);
  });
}
var pause = () => new Promise((r) => setTimeout(r, 0));
function frames(n = 1) {
  return new Promise((resolve) => {
    let left = n;
    let done = false;
    const finish2 = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    const step2 = () => --left <= 0 ? finish2() : requestAnimationFrame(step2);
    requestAnimationFrame(step2);
    setTimeout(finish2, 60 * n + 60);
  });
}
var PERF = [];
function perf(what, parts) {
  const line = what + " " + Object.entries(parts).map(([k, v]) => k + "=" + (typeof v === "number" ? Math.round(v) : v)).join(" ");
  PERF.push((/* @__PURE__ */ new Date()).toISOString().slice(11, 19) + " " + line);
  if (PERF.length > 24) PERF.shift();
  if (typeof console !== "undefined") console.debug("[cam] perf", line);
}
var getPerf = () => PERF.slice();
var isStandalone = () => typeof navigator !== "undefined" && navigator.standalone === true || typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;
var FrameLoop = class {
  constructor(video2, fn, { maxFps = 0, fallbackFps = 30 } = {}) {
    this.video = video2;
    this.fn = fn;
    this.maxFps = maxFps;
    this.fallbackFps = fallbackFps;
    this.on = false;
    this.seq = 0;
    this.useRaf = !(video2 && video2.requestVideoFrameCallback);
  }
  start() {
    if (this.on) return this;
    this.on = true;
    this.last = 0;
    this.lastCb = performance.now();
    this._arm();
    this.watch = setInterval(() => {
      if (this.on && !this.useRaf && performance.now() - this.lastCb > 450) {
        this.useRaf = true;
        this._arm();
      }
    }, 200);
    return this;
  }
  _arm() {
    const id = ++this.seq;
    const cb = (now) => {
      if (id !== this.seq || !this.on) return;
      this.lastCb = performance.now();
      const fps = this.useRaf ? this.maxFps || this.fallbackFps : this.maxFps;
      if (!fps || now - this.last >= 1e3 / fps - 4) {
        this.last = now;
        try {
          this.fn(now);
        } catch (e) {
          log("frame loop", e);
        }
      }
      if (id === this.seq && this.on) this._arm();
    };
    if (this.useRaf) requestAnimationFrame(cb);
    else this.video.requestVideoFrameCallback(cb);
  }
  stop() {
    this.on = false;
    this.seq++;
    clearInterval(this.watch);
  }
};

// src/dom.js
var SVG_NS = "http://www.w3.org/2000/svg";
var ICONS = {
  flash: [["path", { d: "M13 2 5 14h6l-1 8 9-12h-6l0-8z" }]],
  timer: [
    ["circle", { cx: 12, cy: 13.5, r: 7.5 }],
    ["path", { d: "M12 9.5v4l2.5 2M9.5 2.5h5" }]
  ],
  settings: [
    ["path", { d: "M4 7h9M17 7h3M4 12h3M11 12h9M4 17h10M18 17h2" }],
    ["circle", { cx: 15, cy: 7, r: 2 }],
    ["circle", { cx: 9, cy: 12, r: 2 }],
    ["circle", { cx: 16, cy: 17, r: 2 }]
  ],
  flip: [
    ["path", { d: "M4.5 10a8 8 0 0 1 14-3.2L20 8.5M19.5 14a8 8 0 0 1-14 3.2L4 15.5" }],
    ["path", { d: "M20 4.5v4h-4M4 19.5v-4h4" }]
  ],
  torch: [["path", { d: "M8 3h8v3.5l-2 3V20a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V9.5l-2-3V3zM8 6.5h8M12 12v2" }]],
  filter: [
    ["circle", { cx: 9, cy: 9.5, r: 5.5 }],
    ["circle", { cx: 15, cy: 9.5, r: 5.5 }],
    ["circle", { cx: 12, cy: 14.5, r: 5.5 }]
  ],
  aspect: [["rect", { x: 4, y: 6, width: 16, height: 12, rx: 2 }]],
  // modes (shown in the rail on wide screens)
  lapse: [
    ["circle", { cx: 12, cy: 12, r: 8.5, "stroke-dasharray": "1.6 2.85" }],
    ["path", { d: "M12 7.5V12l3 2" }]
  ],
  slomo: [
    ["circle", { cx: 12, cy: 12, r: 8.5 }],
    ["circle", { cx: 12, cy: 12, r: 4, "stroke-dasharray": "1.2 2.4" }]
  ],
  cinematic: [["path", { d: "M4 10h16v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8zM4 10l-.6-3.2 15.7-3 .6 3.1L4 10M9 5.7l2.4 2.9M14 4.8l2.4 2.8" }]],
  video: [
    ["rect", { x: 2.5, y: 6.5, width: 13, height: 11, rx: 2.5 }],
    ["path", { d: "m15.5 10.8 6-3.3v9l-6-3.3" }]
  ],
  photo: [
    ["path", { d: "M5 7.5h2.6L9.2 5h5.6l1.6 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9.5a2 2 0 0 1 2-2z" }],
    ["circle", { cx: 12, cy: 13, r: 3.5 }]
  ],
  portrait: [
    ["circle", { cx: 12, cy: 8.5, r: 4 }],
    ["path", { d: "M4.5 20c.6-4 3.6-6 7.5-6s6.9 2 7.5 6" }]
  ],
  night: [["path", { d: "M20 14.2A8.3 8.3 0 0 1 9.8 4a8.3 8.3 0 1 0 10.2 10.2z" }]],
  pano: [["path", { d: "M3 6.5c6 2 12 2 18 0v11c-6-2-12-2-18 0v-11z" }]],
  native: [
    ["rect", { x: 6.5, y: 2.5, width: 11, height: 19, rx: 2.5 }],
    ["path", { d: "M10.5 5.5h3" }]
  ]
};
function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of ICONS[name] || []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  }
  return svg;
}
var toastTimer = 0;
function toast(message, ms = 2600) {
  const t = $("toast");
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, ms);
}
var dialogResolve = null;
function closeDialog(value) {
  $("dialog").hidden = true;
  const r = dialogResolve;
  dialogResolve = null;
  if (r) r(value);
}
function ask(message, okLabel = "OK", cancelLabel = "Cancel", danger = false) {
  if (dialogResolve) closeDialog(false);
  $("dialogmsg").textContent = message;
  const yes = $("dialogyes");
  yes.textContent = okLabel;
  yes.className = "pill " + (danger ? "danger" : "primary");
  $("dialogno").textContent = cancelLabel;
  $("dialog").hidden = false;
  return new Promise((resolve) => {
    dialogResolve = resolve;
  });
}
function initDialog() {
  $("dialogyes").addEventListener("click", () => closeDialog(true));
  $("dialogno").addEventListener("click", () => closeDialog(false));
}
function setBusy(text) {
  const b = $("busy");
  if (text) {
    $("busytext").textContent = text;
    b.hidden = false;
    document.body.classList.add("busy");
  } else {
    b.hidden = true;
    document.body.classList.remove("busy");
  }
}
function switchRow(label, sub, value, onChange2) {
  const sw = el("button", { class: "switch", role: "switch", "aria-checked": String(!!value), "aria-label": label });
  sw.addEventListener("click", async () => {
    const next = sw.getAttribute("aria-checked") !== "true";
    sw.setAttribute("aria-checked", String(next));
    const result = await onChange2(next);
    if (result === false) sw.setAttribute("aria-checked", String(!next));
  });
  return el("div", { class: "row" }, el("span", { class: "lbl" }, label, sub ? el("span", { class: "sub", text: sub }) : null), sw);
}
function segRow(label, sub, options, value, onChange2) {
  const seg = el("div", { class: "seg", role: "group", "aria-label": label });
  const buttons = options.map(([v, text]) => {
    const b = el("button", { text, class: v === value ? "on" : "" });
    b.addEventListener("click", () => {
      buttons.forEach((x) => x.classList.toggle("on", x === b));
      onChange2(v);
    });
    return b;
  });
  seg.append(...buttons);
  return el("div", { class: "row" }, el("span", { class: "lbl" }, label, sub ? el("span", { class: "sub", text: sub }) : null), seg);
}

// src/store.js
var store_exports = {};
__export(store_exports, {
  LIMITS: () => LIMITS,
  TTL_MS: () => TTL_MS,
  add: () => add,
  all: () => all,
  clear: () => clear,
  count: () => count,
  del: () => del,
  get: () => get,
  init: () => init,
  latest: () => latest,
  requestPersistence: () => requestPersistence,
  retry: () => retry,
  settled: () => settled,
  status: () => status,
  sweep: () => sweep,
  thumbOf: () => thumbOf,
  usage: () => usage
});
var DB_NAME = "camera-roll";
var LEGACY_DB = "camera-app";
var STORE = "media";
var TTL_MS = 24 * 60 * 60 * 1e3;
var LIMITS = { open: 2500, read: 2500, write: 1e4, writePerMB: 100 };
var state = {
  mode: "starting",
  // 'starting' | 'disk' | 'memory'
  reason: "",
  // why we are in memory mode
  openMs: null,
  lastWriteMs: null,
  failures: 0,
  noticed: false
};
var live = /* @__PURE__ */ new Map();
var gone = /* @__PURE__ */ new Set();
var db = null;
var opening = null;
var hooks = {
  onChange() {
  },
  /** @param {string} _message */
  onNotice(_message) {
  }
};
var writeChain = Promise.resolve();
var pendingWrites = 0;
var uidSeq = 0;
var changeTimer = 0;
function changed() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    try {
      hooks.onChange();
    } catch (e) {
      log("store change hook", e);
    }
  }, 0);
}
function makeUid(created) {
  uidSeq = (uidSeq + 1) % 46656;
  const rand = Math.floor(Math.random() * 46656);
  return created.toString(36).padStart(9, "0") + "-" + uidSeq.toString(36).padStart(3, "0") + rand.toString(36).padStart(3, "0");
}
var timeoutError = (what) => Object.assign(new Error(what + " did not respond"), { timeout: true });
function openDb() {
  if (db) return Promise.resolve(db);
  if (opening) return opening;
  const started2 = performance.now();
  const attempt = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: "uid" });
    };
    req.onsuccess = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) {
        d.close();
        reject(new Error("Local storage is damaged"));
        return;
      }
      d.onversionchange = () => {
        d.close();
        if (db === d) db = null;
      };
      d.onclose = () => {
        if (db === d) db = null;
        log("storage: connection closed by the system");
      };
      resolve(d);
    };
    req.onerror = () => reject(req.error || new Error("Could not open local storage"));
    req.onblocked = () => log("storage: open is waiting for another tab");
  });
  opening = new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(timeoutError("Local storage"));
    }, LIMITS.open);
    attempt.then(
      (d) => {
        clearTimeout(timer);
        db = d;
        state.openMs = Math.round(performance.now() - started2);
        if (late) recover("opened late (" + state.openMs + " ms)");
        else resolve(d);
      },
      (e) => {
        clearTimeout(timer);
        if (!late) reject(e);
        else log("storage: open failed after the time limit", e);
      }
    );
  }).finally(() => {
    opening = null;
  });
  return opening;
}
function txOnce(mode, work, ms) {
  return openDb().then(
    (d) => new Promise((resolve, reject) => {
      let t;
      let req;
      let done = false;
      let timedOut = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        timedOut = true;
        reject(timeoutError("Local storage"));
      }, ms);
      const finish2 = (fn, v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn(v);
      };
      try {
        t = d.transaction(STORE, mode);
        req = work(t.objectStore(STORE));
      } catch (e) {
        if (db === d) db = null;
        try {
          d.close();
        } catch {
        }
        finish2(reject, Object.assign(e instanceof Error ? e : new Error(String(e)), { stale: true }));
        return;
      }
      t.oncomplete = () => {
        if (timedOut) recover("a slow operation finished");
        else finish2(resolve, req ? req.result : void 0);
      };
      t.onabort = t.onerror = () => finish2(reject, t.error || req && req.error || new Error("Storage error"));
    })
  );
}
async function tx(mode, work, ms) {
  try {
    return await txOnce(mode, work, ms);
  } catch (e) {
    if (!e || !e.stale) throw e;
    log("storage: reconnecting", e);
    return txOnce(mode, work, ms);
  }
}
function toMemory(reason) {
  if (state.mode === "memory") return;
  state.mode = "memory";
  state.reason = reason;
  log("storage: keeping captures in memory", reason);
  changed();
}
function recover(why) {
  if (state.mode === "disk" && ![...live.values()].some((r) => r.memOnly && !r.writing)) return;
  log("storage: disk available", why || "");
  state.mode = "disk";
  state.reason = "";
  state.failures = 0;
  for (const rec of live.values()) if (rec.memOnly && !rec.writing) queueWrite(rec);
  changed();
}
var pack = (r) => ({
  uid: r.uid,
  type: r.type,
  blob: r.blob,
  thumb: r.thumb || null,
  created: r.created,
  w: r.w || 0,
  h: r.h || 0,
  duration: r.duration || 0,
  mode: r.mode || (r.type === "video" ? "video" : "photo"),
  size: r.size || (r.blob ? r.blob.size : 0)
});
function queueWrite(rec) {
  rec.writing = true;
  pendingWrites++;
  writeChain = writeChain.then(() => writeOne(rec)).catch((e) => log("storage: write", e)).finally(() => {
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
  if (state.mode === "memory") {
    rec.memOnly = true;
    return;
  }
  const t0 = performance.now();
  const ms = LIMITS.write + Math.round((rec.size || 0) / 1048576 * LIMITS.writePerMB);
  try {
    await tx("readwrite", (s) => s.put(pack(rec)), ms);
    state.lastWriteMs = Math.round(performance.now() - t0);
    state.failures = 0;
    if (state.mode === "starting") state.mode = "disk";
    rec.memOnly = false;
    live.delete(rec.uid);
    if (gone.has(rec.uid)) {
      gone.delete(rec.uid);
      await tx("readwrite", (s) => s.delete(rec.uid), LIMITS.read).catch((e) => log("storage: delete", e));
    }
  } catch (e) {
    rec.memOnly = true;
    state.failures++;
    log("storage: could not write a capture to disk", e);
    if (e && e.name === "QuotaExceededError") {
      hooks.onNotice("Storage is full. New captures are kept only until the app closes: save or delete some.");
      toMemory("storage full");
    } else if (e && e.timeout || state.failures >= 2) toMemory(errText(e));
  }
}
function notifyMemory() {
  if (state.noticed) return;
  state.noticed = true;
  hooks.onNotice("Storage is not responding, so captures are kept in memory until the app closes. Save the ones you want now.");
}
function init(h = {}) {
  hooks = { ...hooks, ...h };
  openDb().then(
    () => {
      if (state.mode === "starting") state.mode = "disk";
      log("storage: disk ready in " + state.openMs + " ms");
      changed();
      sweep().catch((e) => log("storage: sweep", e));
      importLegacy().catch((e) => log("storage: legacy import", e));
    },
    (e) => toMemory(errText(e))
  );
}
function add(record, uid) {
  const created = Math.floor(record.created || Date.now());
  const rec = { ...record, created, uid: uid || makeUid(created) };
  rec.id = rec.uid;
  if (!rec.size && rec.blob) rec.size = rec.blob.size;
  live.set(rec.uid, rec);
  if (state.mode === "memory") {
    rec.memOnly = true;
    notifyMemory();
  } else queueWrite(rec);
  changed();
  return rec;
}
async function all() {
  let disk = [];
  if (state.mode !== "memory") {
    try {
      disk = await tx("readonly", (s) => s.getAll(), LIMITS.read) || [];
      if (state.mode === "starting") state.mode = "disk";
    } catch (e) {
      log("storage: read", e);
      toMemory(errText(e));
    }
  }
  const out = /* @__PURE__ */ new Map();
  for (const r of disk) {
    if (gone.has(r.uid)) continue;
    r.id = r.uid;
    out.set(r.uid, r);
  }
  for (const r of live.values()) if (!gone.has(r.uid) && !out.has(r.uid)) out.set(r.uid, r);
  return [...out.values()].sort((a, b) => b.created - a.created || (a.uid < b.uid ? 1 : -1));
}
async function get(uid) {
  const mem = live.get(uid);
  if (mem && !gone.has(uid)) return mem;
  if (state.mode === "memory" || gone.has(uid)) return null;
  try {
    const r = await tx("readonly", (s) => s.get(uid), LIMITS.read);
    if (r) r.id = r.uid;
    return r || null;
  } catch (e) {
    log("storage: get", e);
    return null;
  }
}
async function del(uid) {
  const rec = live.get(uid);
  if (rec) {
    live.delete(uid);
    if (rec.writing) gone.add(uid);
  }
  if (state.mode !== "memory") {
    try {
      await tx("readwrite", (s) => s.delete(uid), LIMITS.read);
    } catch (e) {
      log("storage: delete", e);
      if (!rec) throw e;
    }
  }
  changed();
}
async function clear() {
  for (const rec of live.values()) if (rec.writing) gone.add(rec.uid);
  live.clear();
  if (state.mode !== "memory") await tx("readwrite", (s) => s.clear(), LIMITS.read);
  changed();
}
async function count() {
  const mem = () => {
    let n = 0;
    for (const r of live.values()) if (!gone.has(r.uid)) n++;
    return n;
  };
  if (state.mode === "memory") return mem();
  try {
    const keys = await tx("readonly", (s) => s.getAllKeys(), LIMITS.read) || [];
    const seen = /* @__PURE__ */ new Set();
    for (const k of keys) if (!gone.has(k)) seen.add(k);
    for (const r of live.values()) if (!gone.has(r.uid)) seen.add(r.uid);
    return seen.size;
  } catch (e) {
    log("storage: count", e);
    toMemory(errText(e));
    return mem();
  }
}
async function latest() {
  let best = null;
  for (const r of live.values()) if (!gone.has(r.uid) && (!best || r.uid > best.uid)) best = r;
  if (state.mode === "memory") return best;
  try {
    const r = await tx(
      "readonly",
      (s) => {
        const req = s.openCursor(null, "prev");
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
    log("storage: latest", e);
    toMemory(errText(e));
  }
  return best;
}
async function sweep(now = Date.now()) {
  let n = 0;
  for (const r of [...live.values()]) {
    if (now - r.created > TTL_MS) {
      live.delete(r.uid);
      if (r.writing) gone.add(r.uid);
      n++;
    }
  }
  if (state.mode !== "memory") {
    await tx(
      "readwrite",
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
function retry() {
  if (state.mode !== "memory") return;
  tx("readonly", (s) => s.count(), LIMITS.read).then(
    () => recover("answered on retry"),
    () => {
    }
  );
}
function settled() {
  return writeChain.then(() => pendingWrites ? settled() : void 0);
}
function status() {
  let memOnly = 0;
  for (const r of live.values()) if (r.memOnly) memOnly++;
  return { mode: state.mode, reason: state.reason, openMs: state.openMs, lastWriteMs: state.lastWriteMs, pendingWrites, inMemory: live.size, memOnly };
}
async function usage() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      return { used: e.usage ?? null, quota: e.quota ?? null };
    }
  } catch {
  }
  return { used: null, quota: null };
}
async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch {
  }
  return false;
}
var thumbOf = (rec) => rec.thumb || rec.poster || (rec.type === "image" ? rec.blob : null);
function legacyTx(old, mode, work) {
  return new Promise((resolve, reject) => {
    let req;
    let t;
    try {
      t = old.transaction("media", mode);
      req = work(t.objectStore("media"));
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(req ? req.result : void 0);
    t.onabort = t.onerror = () => reject(t.error || new Error("Storage error"));
  });
}
async function importLegacy() {
  if (typeof indexedDB.databases !== "function") return;
  const names = await indexedDB.databases();
  if (!names.some((d) => d.name === LEGACY_DB)) return;
  const old = await new Promise((resolve, reject) => {
    const req = indexedDB.open(LEGACY_DB);
    req.onupgradeneeded = () => {
      try {
        req.transaction.abort();
      } catch {
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open the previous gallery"));
  });
  try {
    old.onversionchange = () => old.close();
    if (!old.objectStoreNames.contains("media")) return;
    const items2 = await legacyTx(old, "readonly", (s) => s.getAll()) || [];
    if (!items2.length) return;
    const now = Date.now();
    const moved = [];
    for (const i of items2) {
      if (!i || !i.blob || !i.created || now - i.created > TTL_MS) continue;
      const video2 = i.type === "video";
      const created = Math.floor(i.created);
      const uid = created.toString(36).padStart(9, "0") + "-L" + String(i.id).padStart(6, "0");
      moved.push({
        key: i.id,
        rec: add(
          {
            type: video2 ? "video" : "image",
            blob: i.blob,
            thumb: i.thumb || i.poster || null,
            created,
            w: i.w || 0,
            h: i.h || 0,
            duration: i.duration || 0,
            mode: i.mode || (video2 ? "video" : "photo"),
            size: i.blob.size
          },
          uid
        )
      });
    }
    await settled();
    const safe = moved.filter((m) => !m.rec.memOnly && !live.has(m.rec.uid)).map((m) => m.key);
    const expired = items2.filter((i) => i && (!i.created || now - i.created > TTL_MS)).map((i) => i.id);
    await legacyTx(old, "readwrite", (s) => {
      for (const k of [...safe, ...expired]) if (k != null) s.delete(k);
      return null;
    });
    log("storage: brought over " + safe.length + " capture(s) from the previous version");
  } finally {
    old.close();
  }
}

// src/settings.js
var KEY = "cam.settings.v2";
var DEFAULTS = Object.freeze({
  mode: "photo",
  facing: "environment",
  // 'environment' | 'user'
  deviceId: "",
  // '' = automatic lens selection by iOS
  zoom: 1,
  flash: "off",
  // photo family: 'off' | 'auto' | 'on'
  torch: false,
  // video family
  timer: 0,
  // 0 | 3 | 5 | 10 seconds
  aspect: "4:3",
  // '4:3' | '16:9' | '1:1'
  filter: "none",
  ev: 0,
  // -2..+2 (software exposure, photos)
  depth: 6,
  // 1..10 background blur strength (portrait / cinematic)
  grid: false,
  level: false,
  mirrorFront: false,
  qr: true,
  wbLock: false,
  sysStill: false,
  // experimental: iOS still pipeline (ImageCapture.takePhoto)
  jpegQ: 0.92,
  videoRes: "1080",
  // '720' | '1080' | '2160'
  videoFps: 30,
  // 24 | 30 | 60
  hevc: false,
  audio: true,
  lapseInterval: 500,
  // ms between frames
  slomo: 2,
  // 2 | 4
  nativeKind: "photo"
  // 'photo' | 'video'
});
var MODES = ["lapse", "slomo", "cinematic", "video", "photo", "portrait", "night", "pano", "native"];
var MODE_LABEL = {
  lapse: "TIME-LAPSE",
  slomo: "SLO-MO",
  cinematic: "CINEMATIC",
  video: "VIDEO",
  photo: "PHOTO",
  portrait: "PORTRAIT",
  night: "NIGHT",
  pano: "PANO",
  native: "SYSTEM"
};
var VALID = {
  mode: (v) => MODES.includes(v),
  facing: (v) => v === "environment" || v === "user",
  deviceId: (v) => typeof v === "string" && v.length < 300,
  zoom: (v) => typeof v === "number" && v >= 0.1 && v <= 30,
  flash: (v) => ["off", "auto", "on"].includes(v),
  torch: (v) => typeof v === "boolean",
  timer: (v) => [0, 3, 5, 10].includes(v),
  aspect: (v) => ["4:3", "16:9", "1:1"].includes(v),
  filter: (v) => typeof v === "string" && v.length < 20,
  ev: (v) => typeof v === "number" && v >= -2 && v <= 2,
  depth: (v) => typeof v === "number" && v >= 1 && v <= 10,
  grid: (v) => typeof v === "boolean",
  level: (v) => typeof v === "boolean",
  mirrorFront: (v) => typeof v === "boolean",
  qr: (v) => typeof v === "boolean",
  wbLock: (v) => typeof v === "boolean",
  sysStill: (v) => typeof v === "boolean",
  jpegQ: (v) => typeof v === "number" && v >= 0.5 && v <= 1,
  videoRes: (v) => ["720", "1080", "2160"].includes(v),
  videoFps: (v) => [24, 30, 60].includes(v),
  hevc: (v) => typeof v === "boolean",
  audio: (v) => typeof v === "boolean",
  lapseInterval: (v) => [500, 1e3, 2e3, 5e3].includes(v),
  slomo: (v) => v === 2 || v === 4,
  nativeKind: (v) => v === "photo" || v === "video"
};
function load() {
  const s = { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object") {
        for (const k of Object.keys(DEFAULTS)) {
          if (Object.prototype.hasOwnProperty.call(obj, k) && VALID[k] && VALID[k](obj[k])) s[k] = obj[k];
        }
      }
    }
  } catch {
  }
  s.torch = false;
  return s;
}
var saveTimer = 0;
function save(state3) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const out = {};
      for (const k of Object.keys(DEFAULTS)) out[k] = state3[k];
      localStorage.setItem(KEY, JSON.stringify(out));
    } catch {
    }
  }, 150);
}

// src/camera.js
var APPLY_MS = 3e3;
var apply = (track, constraints) => withTimeout(track.applyConstraints(constraints), APPLY_MS, "Camera setting");
function waitForVideo(video2, ms = 4e3) {
  return new Promise((resolve) => {
    if (video2.readyState >= 2 && video2.videoWidth > 0) return resolve(true);
    let done = false;
    const finish2 = (ok) => {
      if (done) return;
      done = true;
      video2.removeEventListener("loadeddata", onData);
      video2.removeEventListener("resize", onData);
      clearTimeout(timer);
      resolve(ok);
    };
    const onData = () => {
      if (video2.videoWidth > 0) finish2(true);
    };
    video2.addEventListener("loadeddata", onData);
    video2.addEventListener("resize", onData);
    const timer = setTimeout(() => finish2(video2.videoWidth > 0), ms);
  });
}
var Camera = class {
  /**
   * @param {HTMLVideoElement} video preview element
   * @param {{onLost?: () => void, onMute?: () => void, onUnmute?: () => void}} hooks
   *        onLost: the system ended the stream; onMute/onUnmute: it was interrupted / came back
   */
  constructor(video2, hooks2 = {}) {
    this.video = video2;
    this.hooks = hooks2;
    this.q = new Queue();
    this.stream = null;
    this.track = null;
    this.caps = {};
    this.req = null;
    this.front = false;
    this.zoom = 1;
    this.torchOn = false;
    this.opening = false;
    this._zoomWanted = null;
    this._zoomBusy = false;
    this._gen = 0;
  }
  get live() {
    return !!(this.track && this.track.readyState === "live");
  }
  /** True when the camera itself can zoom (always the case on iOS 17+). */
  get hwZoom() {
    const z = this.caps && this.caps.zoom;
    return !!(z && typeof z.max === "number" && z.max > (z.min ?? 1));
  }
  get zoomRange() {
    if (this.hwZoom) return { min: this.caps.zoom.min ?? 1, max: this.caps.zoom.max };
    return { min: 1, max: 6 };
  }
  get hasTorch() {
    return !!(this.caps && this.caps.torch) && !this.front;
  }
  get canLockWb() {
    const m = this.caps && this.caps.whiteBalanceMode;
    return Array.isArray(m) && m.includes("manual") && m.includes("continuous");
  }
  frameSize() {
    return { w: this.video.videoWidth || 0, h: this.video.videoHeight || 0 };
  }
  /**
   * (Re)open the camera.
   * @param {{facing: string, deviceId?: string, width: number, height: number, fps: number, zoom?: number}} opts
   */
  open(opts) {
    return this.q.run(() => this._open(opts));
  }
  async _open(opts) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error("This browser does not allow camera access here (HTTPS is required).");
      e.name = "NotSupportedError";
      throw e;
    }
    this.opening = true;
    const gen = ++this._gen;
    try {
      this._stopTracks();
      const size = {
        width: { ideal: opts.width },
        height: { ideal: opts.height },
        frameRate: { ideal: opts.fps }
      };
      const attempts = [];
      if (opts.deviceId) attempts.push({ ...size, deviceId: { exact: opts.deviceId } });
      attempts.push({ ...size, facingMode: { ideal: opts.facing } });
      attempts.push({ facingMode: { ideal: opts.facing } });
      attempts.push(true);
      let stream = null;
      let lastErr = null;
      let usedDevice = false;
      for (let i = 0; i < attempts.length; i++) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: attempts[i], audio: false });
          usedDevice = !!(opts.deviceId && i === 0);
          break;
        } catch (e) {
          lastErr = e;
          log("getUserMedia attempt", i, e);
          if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) throw e;
        }
      }
      if (!stream) throw lastErr || new Error("No camera available");
      if (gen !== this._gen) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error("Superseded");
      }
      const track = stream.getVideoTracks()[0];
      this.stream = stream;
      this.track = track;
      this.req = { width: opts.width, height: opts.height, fps: opts.fps };
      this.usedDevice = usedDevice;
      try {
        this.caps = track.getCapabilities && track.getCapabilities() || {};
      } catch {
        this.caps = {};
      }
      let settings = {};
      try {
        settings = track.getSettings() || {};
      } catch {
      }
      this.front = settings.facingMode ? settings.facingMode === "user" : !usedDevice && opts.facing === "user";
      this.label = track.label || "";
      this.deviceId = settings.deviceId || "";
      this.torchOn = false;
      track.addEventListener("ended", () => {
        if (this.track === track) {
          log("track ended");
          this.hooks.onLost && this.hooks.onLost();
        }
      });
      track.addEventListener("mute", () => {
        if (this.track === track) {
          log("track muted");
          this.hooks.onMute && this.hooks.onMute();
        }
      });
      track.addEventListener("unmute", () => {
        if (this.track === track) {
          log("track unmuted");
          this.hooks.onUnmute && this.hooks.onUnmute();
        }
      });
      const video2 = this.video;
      video2.srcObject = stream;
      try {
        await withTimeout(video2.play(), 2500, "Preview start");
      } catch (e) {
        log("video.play", e);
      }
      await waitForVideo(video2);
      const range = this.zoomRange;
      this.zoom = clamp(opts.zoom ?? 1, range.min, range.max);
      if (this.hwZoom && Math.abs(this.zoom - 1) > 1e-3) {
        try {
          await apply(track, { advanced: [{ zoom: this.zoom }] });
        } catch (e) {
          log("initial zoom", e);
          this.zoom = 1;
        }
      }
      log("camera open", {
        label: this.label,
        front: this.front,
        frame: this.frameSize(),
        zoom: this.caps.zoom || null,
        torch: !!this.caps.torch
      });
      return this;
    } finally {
      this.opening = false;
    }
  }
  _stopTracks() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop();
        } catch {
        }
      }
    }
    this.stream = null;
    this.track = null;
    this.torchOn = false;
  }
  /** Stop the camera (queued so it never races an open). */
  stop() {
    this._gen++;
    return this.q.run(() => {
      this._stopTracks();
      try {
        this.video.srcObject = null;
      } catch {
      }
    });
  }
  /** Set zoom; with a multi-lens camera this is what switches lenses. Coalesces rapid calls (pinch). */
  setZoom(z) {
    const range = this.zoomRange;
    this.zoom = clamp(z, range.min, range.max);
    if (!this.hwZoom) return this.zoom;
    this._zoomWanted = this.zoom;
    if (!this._zoomBusy) this._pumpZoom();
    return this.zoom;
  }
  async _pumpZoom() {
    this._zoomBusy = true;
    try {
      while (this._zoomWanted != null) {
        const z = this._zoomWanted;
        this._zoomWanted = null;
        await this.q.run(async () => {
          const track = this.track;
          if (!track || track.readyState !== "live") return;
          try {
            await apply(track, { advanced: [{ zoom: z }] });
          } catch (e) {
            log("zoom", z, e);
          }
        });
      }
    } finally {
      this._zoomBusy = false;
    }
  }
  setTorch(on) {
    on = !!on;
    return this.q.run(async () => {
      const track = this.track;
      if (!track || track.readyState !== "live" || !this.hasTorch) {
        this.torchOn = false;
        return false;
      }
      if (this.torchOn === on) return on;
      try {
        await apply(track, { advanced: [{ torch: on }] });
        this.torchOn = on;
      } catch (e) {
        log("torch", e);
        this.torchOn = false;
      }
      return this.torchOn;
    });
  }
  setWbLock(on) {
    return this.q.run(async () => {
      const track = this.track;
      if (!track || !this.canLockWb) return false;
      try {
        await apply(track, { advanced: [{ whiteBalanceMode: on ? "manual" : "continuous" }] });
        return true;
      } catch (e) {
        log("whiteBalance", e);
        return false;
      }
    });
  }
  /**
   * Change the capture frame rate. A low rate lets the sensor use a longer exposure (night mode).
   * Zoom and torch are re-applied because reconfiguring the camera can reset them.
   */
  setFrameRate(fps) {
    return this.q.run(async () => {
      const track = this.track;
      if (!track || track.readyState !== "live" || !this.req) return false;
      try {
        await apply(track, {
          width: { ideal: this.req.width },
          height: { ideal: this.req.height },
          frameRate: { ideal: fps }
        });
        if (this.hwZoom) await apply(track, { advanced: [{ zoom: this.zoom }] });
        if (this.torchOn) await apply(track, { advanced: [{ torch: true }] });
        return true;
      } catch (e) {
        log("frameRate", fps, e);
        return false;
      }
    });
  }
  /** Run something that must not overlap camera reconfiguration (e.g. a system still capture). */
  exclusive(fn) {
    return this.q.run(fn);
  }
  async devices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter((d) => d.kind === "videoinput" && d.deviceId);
    } catch {
      return [];
    }
  }
  measuredFps(ms = 700) {
    const video2 = this.video;
    if (!video2.requestVideoFrameCallback) return Promise.resolve(0);
    return new Promise((resolve) => {
      let n = 0;
      let first = 0;
      let last = 0;
      let stop = false;
      const tick = (now) => {
        if (stop) return;
        if (!first) first = now;
        last = now;
        n++;
        video2.requestVideoFrameCallback(tick);
      };
      video2.requestVideoFrameCallback(tick);
      sleep(ms).then(() => {
        stop = true;
        resolve(n > 1 && last > first ? (n - 1) * 1e3 / (last - first) : 0);
      });
    });
  }
};

// src/frame.js
function aspectValue(aspect, portrait) {
  const base = aspect === "16:9" ? 16 / 9 : aspect === "1:1" ? 1 : 4 / 3;
  return portrait ? 1 / base : base;
}
function cropRect(vw, vh, ar, zoom = 1) {
  let w = vw;
  let h = vw / ar;
  if (h > vh) {
    h = vh;
    w = vh * ar;
  }
  w /= zoom;
  h /= zoom;
  return { sx: (vw - w) / 2, sy: (vh - h) / 2, sw: w, sh: h };
}
var MAX_CANVAS_PIXELS = 16e6;
function grab(source, vw, vh, o = {}) {
  const ar = o.ar || vw / vh;
  const r = cropRect(vw, vh, ar, o.zoom || 1);
  let outW = Math.round(r.sw);
  let outH = Math.round(r.sh);
  const maxPixels = o.maxPixels || MAX_CANVAS_PIXELS;
  let scale = 1;
  if (outW * outH > maxPixels) scale = Math.sqrt(maxPixels / (outW * outH));
  if (o.maxDim && Math.max(outW, outH) * scale > o.maxDim) scale = o.maxDim / Math.max(outW, outH);
  outW = Math.max(2, Math.round(outW * scale));
  outH = Math.max(2, Math.round(outH * scale));
  const canvas = makeCanvas(outW, outH);
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: !!o.readback });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (o.mirror) {
    ctx.translate(outW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, 0, 0, outW, outH);
  if (o.mirror) ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}
var FILTERS = {
  none: { label: "Original", ops: [] },
  vivid: { label: "Vivid", ops: [["saturate", 1.4], ["contrast", 1.1]] },
  warm: { label: "Warm", ops: [["sepia", 0.25], ["saturate", 1.3], ["brightness", 1.03]] },
  dramatic: { label: "Dramatic", ops: [["contrast", 1.3], ["saturate", 0.85]] },
  fade: { label: "Fade", ops: [["contrast", 0.85], ["brightness", 1.08], ["saturate", 0.8]] },
  mono: { label: "Mono", ops: [["grayscale", 1], ["contrast", 1.1]] },
  noir: { label: "Noir", ops: [["grayscale", 1], ["contrast", 1.4], ["brightness", 0.92]] },
  sepia: { label: "Sepia", ops: [["sepia", 0.8]] }
};
var evFactor = (ev) => Math.pow(2, ev * 0.6);
function opsFor(filter, ev) {
  const ops = (FILTERS[filter] || FILTERS.none).ops.slice();
  if (ev) ops.push(["brightness", evFactor(ev)]);
  return ops;
}
function cssFilter(filter, ev = 0) {
  const ops = opsFor(filter, ev);
  return ops.length ? ops.map(([f, v]) => `${f}(${Number(v.toFixed(4))})`).join(" ") : "none";
}
function opMatrix(name, v) {
  switch (name) {
    case "brightness":
      return [v, 0, 0, 0, 0, v, 0, 0, 0, 0, v, 0];
    case "contrast": {
      const o = 127.5 * (1 - v);
      return [v, 0, 0, o, 0, v, 0, o, 0, 0, v, o];
    }
    case "saturate":
      return [
        0.213 + 0.787 * v,
        0.715 - 0.715 * v,
        0.072 - 0.072 * v,
        0,
        0.213 - 0.213 * v,
        0.715 + 0.285 * v,
        0.072 - 0.072 * v,
        0,
        0.213 - 0.213 * v,
        0.715 - 0.715 * v,
        0.072 + 0.928 * v,
        0
      ];
    case "grayscale": {
      const k = 1 - clamp(v, 0, 1);
      return [
        0.2126 + 0.7874 * k,
        0.7152 - 0.7152 * k,
        0.0722 - 0.0722 * k,
        0,
        0.2126 - 0.2126 * k,
        0.7152 + 0.2848 * k,
        0.0722 - 0.0722 * k,
        0,
        0.2126 - 0.2126 * k,
        0.7152 - 0.7152 * k,
        0.0722 + 0.9278 * k,
        0
      ];
    }
    case "sepia": {
      const k = 1 - clamp(v, 0, 1);
      return [
        0.393 + 0.607 * k,
        0.769 - 0.769 * k,
        0.189 - 0.189 * k,
        0,
        0.349 - 0.349 * k,
        0.686 + 0.314 * k,
        0.168 - 0.168 * k,
        0,
        0.272 - 0.272 * k,
        0.534 - 0.534 * k,
        0.131 + 0.869 * k,
        0
      ];
    }
    default:
      return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  }
}
function mul(b, a) {
  const out = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] = b[r * 4] * a[c] + b[r * 4 + 1] * a[4 + c] + b[r * 4 + 2] * a[8 + c] + (c === 3 ? b[r * 4 + 3] : 0);
    }
  }
  return out;
}
function filterMatrix(filter, ev = 0) {
  let m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  for (const [name, v] of opsFor(filter, ev)) m = mul(opMatrix(name, v), m);
  return m;
}
var isIdentity = (m) => m.every((v, i) => Math.abs(v - (i === 0 || i === 5 || i === 10 ? 1 : 0)) < 1e-6);
async function applyMatrix(canvas, m) {
  if (isIdentity(m)) return;
  const ctx = canvas.getContext("2d", { alpha: false });
  const W = canvas.width;
  const H = canvas.height;
  const strip = Math.max(16, Math.floor(2e6 / W));
  const [a0, a1, a2, a3, b0, b1, b2, b3, c0, c1, c2, c3] = m;
  for (let y = 0; y < H; y += strip) {
    const h = Math.min(strip, H - y);
    const img = ctx.getImageData(0, y, W, h);
    const d = img.data;
    for (let i = 0, n = d.length; i < n; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      d[i] = a0 * r + a1 * g + a2 * b + a3;
      d[i + 1] = b0 * r + b1 * g + b2 * b + b3;
      d[i + 2] = c0 * r + c1 * g + c2 * b + c3;
    }
    ctx.putImageData(img, 0, y);
    if (y + strip < H) await pause();
  }
}
async function makeThumb(source, sw, sh, max = 360) {
  const s = Math.min(1, max / Math.max(sw, sh));
  const c = makeCanvas(Math.max(2, sw * s), Math.max(2, sh * s));
  const ctx = c.getContext("2d", { alpha: false });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, sw, sh, 0, 0, c.width, c.height);
  const blob = await canvasToBlob(c, "image/jpeg", 0.75);
  freeCanvas(c);
  return blob;
}
var lumaCanvas = null;
function meanLuma(video2) {
  const vw = video2.videoWidth;
  const vh = video2.videoHeight;
  if (!vw || !vh) return 128;
  if (!lumaCanvas) lumaCanvas = makeCanvas(24, 24);
  const ctx = lumaCanvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(video2, 0, 0, vw, vh, 0, 0, 24, 24);
  const d = ctx.getImageData(0, 0, 24, 24).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  return sum / (d.length / 4);
}
function graySquare(source, sw, sh, n = 32) {
  const side = Math.min(sw, sh);
  const c = makeCanvas(n, n);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  const out = new Float32Array(n * n);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) out[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  freeCanvas(c);
  return out;
}
function boxBlurRGBA(data, w, h, radius, passes = 3) {
  radius = Math.max(1, Math.round(radius));
  const tmp = new Uint8ClampedArray(data.length);
  const win = radius * 2 + 1;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += data[row + clamp(k, 0, w - 1) * 4 + ch];
        for (let x = 0; x < w; x++) {
          tmp[row + x * 4 + ch] = sum / win;
          const add2 = Math.min(w - 1, x + radius + 1);
          const sub = Math.max(0, x - radius);
          sum += data[row + add2 * 4 + ch] - data[row + sub * 4 + ch];
        }
      }
    }
    for (let x = 0; x < w; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += tmp[clamp(k, 0, h - 1) * w * 4 + x * 4 + ch];
        for (let y = 0; y < h; y++) {
          data[y * w * 4 + x * 4 + ch] = sum / win;
          const add2 = Math.min(h - 1, y + radius + 1);
          const sub = Math.max(0, y - radius);
          sum += tmp[add2 * w * 4 + x * 4 + ch] - tmp[sub * w * 4 + x * 4 + ch];
        }
      }
    }
  }
}

// src/rec.js
function recorderAvailable() {
  return typeof MediaRecorder === "function";
}
function pickMime({ hevc = false, audio = true } = {}) {
  if (!recorderAvailable()) return "";
  const a = audio ? ",mp4a.40.2" : "";
  const o = audio ? ",opus" : "";
  const list = [];
  if (hevc) list.push("video/mp4;codecs=hvc1.1.6.L123.B0" + a);
  list.push(
    "video/mp4;codecs=avc1.640028" + a,
    // H.264 High: sharper than the Baseline default
    "video/mp4;codecs=avc1" + a,
    "video/mp4",
    "video/webm;codecs=vp9" + o,
    "video/webm;codecs=vp8" + o,
    "video/webm"
  );
  for (const m of list) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
    }
  }
  return "";
}
var hevcRecordingSupported = () => recorderAvailable() && MediaRecorder.isTypeSupported("video/mp4;codecs=hvc1.1.6.L123.B0,mp4a.40.2");
function videoBitrate(w, h, fps, hevc = false) {
  const base = w * h * Math.max(24, fps) * 0.2;
  return Math.round(Math.min(45e6, Math.max(3e6, base)) * (hevc ? 0.62 : 1));
}
async function openMic() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false
    });
    return s;
  } catch (e) {
    log("mic", e);
    return null;
  }
}
function stopStream(stream) {
  if (!stream) return;
  for (const t of stream.getTracks()) {
    try {
      t.stop();
    } catch {
    }
  }
}
var STALL_MS = 6e3;
var Recording = class {
  /**
   * @param {{videoTrack: MediaStreamTrack, audioTrack?: MediaStreamTrack|null, mime: string,
   *          videoBits: number, onStall?: () => void}} o
   */
  constructor(o) {
    this.o = o;
    this.chunks = [];
    this.bytes = 0;
    this.started = 0;
    this.error = null;
    this._stopP = null;
  }
  start() {
    const { videoTrack, audioTrack, mime, videoBits } = this.o;
    const tracks = [videoTrack];
    if (audioTrack) tracks.push(audioTrack);
    const stream = new MediaStream(tracks);
    const opts = { videoBitsPerSecond: videoBits };
    if (audioTrack) opts.audioBitsPerSecond = 128e3;
    if (mime) opts.mimeType = mime;
    let rec;
    try {
      rec = new MediaRecorder(stream, opts);
    } catch (e) {
      log("MediaRecorder with options failed, retrying plain", e);
      rec = new MediaRecorder(stream);
    }
    this.rec = rec;
    this._done = new Promise((resolve) => {
      rec.onstop = () => resolve();
    });
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) {
        this.chunks.push(e.data);
        this.bytes += e.data.size;
      }
    };
    rec.onerror = (e) => {
      this.error = e && e.error || new Error("Recording failed");
      log("recorder error", this.error);
    };
    rec.start(1e3);
    this.started = performance.now();
    if (this.o.onStall) {
      this._stallTimer = setTimeout(() => {
        if (this.rec && this.rec.state === "recording" && this.bytes === 0) this.o.onStall();
      }, STALL_MS);
    }
    return this;
  }
  get active() {
    return !!(this.rec && this.rec.state !== "inactive");
  }
  get seconds() {
    return this.started ? (performance.now() - this.started) / 1e3 : 0;
  }
  /** Stop and return the file. Safe to call more than once. */
  stop() {
    if (this._stopP) return this._stopP;
    this._stopP = (async () => {
      clearTimeout(this._stallTimer);
      const duration = this.seconds;
      const rec = this.rec;
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch (e) {
          log("recorder stop", e);
        }
        await Promise.race([this._done, sleep(4e3)]);
      }
      const type = (rec && rec.mimeType || this.o.mime || "video/mp4").split(";")[0] || "video/mp4";
      const blob = new Blob(this.chunks, { type });
      this.chunks = [];
      return { blob, duration, mime: type };
    })();
    return this._stopP;
  }
};
var CanvasFeed = class {
  constructor({ video: video2, width, height, fps = 30, draw, canvas = null }) {
    this.video = video2;
    this.fps = fps;
    this.draw = draw;
    this.own = !canvas;
    this.canvas = canvas || makeCanvas(even(width), even(height));
    if (this.own) {
      this.canvas.className = "offstage";
      document.body.appendChild(this.canvas);
    }
    this.ctx = this.canvas.getContext("2d", { alpha: false });
    this.running = false;
    this.frames = 0;
  }
  start() {
    this.running = true;
    const paint = () => {
      if (!this.running) return;
      this.draw(this.ctx, this.canvas.width, this.canvas.height);
      this.frames++;
    };
    try {
      paint();
    } catch (e) {
      log("canvas feed first draw", e);
    }
    this.stream = this.canvas.captureStream(this.fps);
    this.track = this.stream.getVideoTracks()[0];
    this.loop = new FrameLoop(this.video, paint, { fallbackFps: this.fps }).start();
    return this.track;
  }
  stop() {
    this.running = false;
    if (this.loop) this.loop.stop();
    stopStream(this.stream);
    this.stream = null;
    this.track = null;
    if (this.own && this.canvas) {
      this.canvas.remove();
      this.canvas.width = this.canvas.height = 1;
    }
  }
};

// src/mp4.js
var muxLib = null;
var loadMuxer = () => muxLib || (muxLib = import("./chunk-G3ETU4A5.js"));
var webCodecsAvailable = () => typeof VideoEncoder === "function" && typeof VideoFrame === "function";
function candidates(width, height, fps) {
  const px = width * height;
  const level2 = px <= 921600 ? fps > 30 ? "20" : "1f" : px <= 2088960 ? fps > 30 ? "2a" : "28" : "33";
  const list = [
    { codec: "avc1.6400" + level2, mux: "avc" },
    // High
    { codec: "avc1.4d00" + level2, mux: "avc" },
    // Main
    { codec: "avc1.42e0" + level2, mux: "avc" },
    // Constrained Baseline
    { codec: "avc1.640033", mux: "avc" },
    { codec: "avc1.42e01f", mux: "avc" },
    { codec: "vp09.00.40.08", mux: "vp9" },
    // browsers without an H.264 encoder
    { codec: "vp8", mux: null }
  ];
  return list.filter((c) => c.mux);
}
async function pickConfig(width, height, fps, bitrate) {
  for (const c of candidates(width, height, fps)) {
    const cfg = { codec: c.codec, width, height, bitrate, framerate: fps };
    if (c.mux === "avc") cfg.avc = { format: "avc" };
    try {
      const r = await VideoEncoder.isConfigSupported(cfg);
      if (r && r.supported) return { cfg, mux: c.mux };
    } catch {
    }
  }
  return null;
}
var Mp4Encoder = class _Mp4Encoder {
  /**
   * @param {{width: number, height: number, fps?: number, bitrate?: number}} o width/height must be even
   */
  static async create(o) {
    if (!webCodecsAvailable()) throw new Error("Video encoder not available in this browser");
    const fps = o.fps || 30;
    const bitrate = o.bitrate || Math.round(Math.min(4e7, Math.max(3e6, o.width * o.height * fps * 0.2)));
    const picked = await pickConfig(o.width, o.height, fps, bitrate);
    if (!picked) throw new Error("No supported video encoder for " + o.width + "x" + o.height);
    const { Muxer, ArrayBufferTarget } = await loadMuxer();
    const enc = new _Mp4Encoder();
    enc.width = o.width;
    enc.height = o.height;
    enc.fps = fps;
    enc.codec = picked.cfg.codec;
    enc.frames = 0;
    enc.error = null;
    enc.muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: picked.mux, width: o.width, height: o.height, frameRate: fps },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset"
    });
    enc.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          enc.muxer.addVideoChunk(chunk, meta);
        } catch (e) {
          enc.error = enc.error || e;
        }
      },
      error: (e) => {
        log("VideoEncoder error", e);
        enc.error = enc.error || e;
      }
    });
    enc.encoder.configure(picked.cfg);
    log("mp4 encoder", picked.cfg.codec, o.width + "x" + o.height, fps + "fps", Math.round(bitrate / 1e6) + "Mbps");
    return enc;
  }
  /** Frames waiting in the encoder; callers use this to shed load. */
  get backlog() {
    return this.encoder && this.encoder.state === "configured" ? this.encoder.encodeQueueSize : 0;
  }
  /**
   * Encode one frame from a canvas.
   * @param {HTMLCanvasElement} canvas  @param {number} timestampUs presentation time in microseconds
   */
  add(canvas, timestampUs, key = false) {
    if (this.error) throw this.error;
    if (!this.encoder || this.encoder.state !== "configured") throw new Error("Encoder closed");
    const frame = new VideoFrame(canvas, {
      timestamp: Math.round(timestampUs),
      duration: Math.round(1e6 / this.fps)
    });
    try {
      this.encoder.encode(frame, { keyFrame: key || this.frames % (this.fps * 2) === 0 });
    } finally {
      frame.close();
    }
    this.frames++;
  }
  /** Finish and return the MP4 as a Blob. */
  async finish() {
    if (!this.encoder) throw new Error("Encoder closed");
    try {
      if (this.encoder.state === "configured") await this.encoder.flush();
      if (this.error) throw this.error;
      if (!this.frames) throw new Error("Nothing was recorded");
      this.muxer.finalize();
      const buffer = this.muxer.target.buffer;
      return new Blob([buffer], { type: "video/mp4" });
    } finally {
      this.close();
    }
  }
  close() {
    try {
      if (this.encoder && this.encoder.state !== "closed") this.encoder.close();
    } catch {
    }
    this.encoder = null;
    this.muxer = null;
  }
};

// src/lapse.js
var OUT_FPS = 30;
var FRAME_US = 1e6 / OUT_FPS;
function fitDims(vw, vh, maxLong) {
  const s = Math.min(1, maxLong / Math.max(vw, vh));
  return { w: even(vw * s), h: even(vh * s) };
}
function drawCover(ctx, video2, W, H, mirror) {
  const vw = video2.videoWidth;
  const vh = video2.videoHeight;
  if (!vw || !vh) return false;
  const ar = W / H;
  let sw = vw;
  let sh = vw / ar;
  if (sh > vh) {
    sh = vh;
    sw = vh * ar;
  }
  if (mirror) {
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video2, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
  if (mirror) ctx.restore();
  return true;
}
var Lapse = class {
  /**
   * @param {{video: HTMLVideoElement, interval: number, mirror?: boolean,
   *          onTick?: (frames: number, outSeconds: number) => void, onLimit?: () => void}} o
   */
  constructor(o) {
    this.o = o;
    this.maxFrames = OUT_FPS * 120;
    this.frames = 0;
    this.running = false;
  }
  async start() {
    const v = this.o.video;
    if (!v.videoWidth) throw new Error("Camera not ready");
    const { w, h } = fitDims(v.videoWidth, v.videoHeight, 1920);
    this.canvas = makeCanvas(w, h);
    this.ctx = this.canvas.getContext("2d", { alpha: false });
    this.enc = await Mp4Encoder.create({ width: w, height: h, fps: OUT_FPS, bitrate: Math.round(w * h * 5.5) });
    if (this.aborted) {
      this.abort();
      throw new Error("Cancelled");
    }
    this.running = true;
    this.t0 = performance.now();
    this._capture();
    this._arm();
    return this;
  }
  /** Give up without producing a file (start took too long, or failed half way). */
  abort() {
    this.aborted = true;
    this.running = false;
    clearTimeout(this.timer);
    if (this.enc) this.enc.close();
    if (this.canvas) freeCanvas(this.canvas);
  }
  _arm() {
    if (!this.running) return;
    const due = this.t0 + this.frames * this.o.interval;
    this.timer = setTimeout(() => {
      if (!this.running) return;
      this._capture();
      this._arm();
    }, Math.max(0, due - performance.now()));
  }
  _capture() {
    try {
      if (!drawCover(this.ctx, this.o.video, this.canvas.width, this.canvas.height, this.o.mirror)) return;
      this.enc.add(this.canvas, this.frames * FRAME_US);
      this.frames++;
      this.o.onTick && this.o.onTick(this.frames, this.frames / OUT_FPS);
      if (this.frames >= this.maxFrames) {
        this.running = false;
        this.o.onLimit && this.o.onLimit();
      }
    } catch (e) {
      log("lapse capture", e);
      this.error = e;
      this.running = false;
      this.o.onLimit && this.o.onLimit();
    }
  }
  get seconds() {
    return (performance.now() - this.t0) / 1e3;
  }
  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    try {
      const blob = await this.enc.finish();
      return { blob, duration: this.frames / OUT_FPS, frames: this.frames, w: this.canvas.width, h: this.canvas.height };
    } finally {
      freeCanvas(this.canvas);
    }
  }
};
var SloMo = class {
  /**
   * @param {{video: HTMLVideoElement, factor: number, mirror?: boolean,
   *          onTick?: (realSeconds: number) => void, onLimit?: () => void}} o
   */
  constructor(o) {
    this.o = o;
    this.maxReal = 20;
    this.running = false;
    this.k = 0;
    this.sources = 0;
    this.blended = 0;
  }
  async start() {
    const v = this.o.video;
    if (!v.videoWidth) throw new Error("Camera not ready");
    const { w, h } = fitDims(v.videoWidth, v.videoHeight, 1280);
    this.w = w;
    this.h = h;
    this.prev = makeCanvas(w, h);
    this.cur = makeCanvas(w, h);
    this.out = makeCanvas(w, h);
    this.pctx = this.prev.getContext("2d", { alpha: false });
    this.cctx = this.cur.getContext("2d", { alpha: false });
    this.octx = this.out.getContext("2d", { alpha: false });
    this.enc = await Mp4Encoder.create({ width: w, height: h, fps: OUT_FPS, bitrate: Math.round(w * h * 7) });
    if (this.aborted) {
      this.abort();
      throw new Error("Cancelled");
    }
    this.running = true;
    this.t0 = 0;
    this.prevT = -1;
    this.loop = new FrameLoop(v, (now) => this._frame(now), { fallbackFps: 60 }).start();
    return this;
  }
  /** Give up without producing a file (start took too long, or failed half way). */
  abort() {
    this.aborted = true;
    this.running = false;
    if (this.loop) this.loop.stop();
    if (this.enc) this.enc.close();
    freeCanvas(this.prev);
    freeCanvas(this.cur);
    freeCanvas(this.out);
  }
  _emit(canvas) {
    this.enc.add(canvas, this.k * FRAME_US);
    this.k++;
  }
  _frame(now) {
    if (!this.running) return;
    try {
      if (!this.t0) this.t0 = now;
      const t = now - this.t0;
      if (!drawCover(this.cctx, this.o.video, this.w, this.h, this.o.mirror)) return;
      this.sources++;
      const f = this.o.factor;
      if (this.prevT < 0) {
        this._emit(this.cur);
      } else {
        const span = (t - this.prevT) * f;
        const startOut = this.prevT * f;
        const endOut = t * f;
        const overloaded = this.enc.backlog > 12;
        while (this.k * (1e3 / OUT_FPS) <= endOut) {
          const T = this.k * (1e3 / OUT_FPS);
          const a = span > 0 ? (T - startOut) / span : 1;
          if (overloaded && endOut - T > 1e3 / OUT_FPS) {
            this.k++;
            continue;
          }
          if (a >= 0.94) this._emit(this.cur);
          else if (a <= 0.06) this._emit(this.prev);
          else {
            this.octx.globalAlpha = 1;
            this.octx.drawImage(this.prev, 0, 0);
            this.octx.globalAlpha = a;
            this.octx.drawImage(this.cur, 0, 0);
            this.octx.globalAlpha = 1;
            this._emit(this.out);
            this.blended++;
          }
        }
      }
      const c = this.prev;
      this.prev = this.cur;
      this.cur = c;
      const x = this.pctx;
      this.pctx = this.cctx;
      this.cctx = x;
      this.prevT = t;
      this.o.onTick && this.o.onTick(t / 1e3);
      if (t / 1e3 >= this.maxReal) {
        this.running = false;
        this.o.onLimit && this.o.onLimit();
      }
    } catch (e) {
      log("slomo frame", e);
      this.error = e;
      this.running = false;
      this.o.onLimit && this.o.onLimit();
    }
  }
  get seconds() {
    return this.prevT > 0 ? this.prevT / 1e3 : 0;
  }
  async stop() {
    this.running = false;
    if (this.loop) this.loop.stop();
    const real = this.seconds;
    try {
      const blob = await this.enc.finish();
      return {
        blob,
        duration: this.k / OUT_FPS,
        frames: this.k,
        w: this.w,
        h: this.h,
        sourceFps: real > 0 ? this.sources / real : 0,
        blended: this.blended
      };
    } finally {
      freeCanvas(this.prev);
      freeCanvas(this.cur);
      freeCanvas(this.out);
    }
  }
};

// src/checksums.js
var checksums_default = {
  "vendor/tflite/tflite-simd.wasm": "2f94d03bec242991db8e34be18802dcd136125f036370a76a050c940c4a07498",
  "vendor/tflite/tflite.wasm": "23eb7aeab713db51e76559d8ed3dbbd3942d007bd1b06dcd7907b5cd68439b5e",
  "vendor/models/selfie_segmentation.tflite": "8d13b7fae74af625c641226813616a2117bd6bca19eb3b75574621fc08557f27"
};

// src/seg.js
var SIMD_PROBE = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  5,
  1,
  96,
  0,
  1,
  123,
  3,
  2,
  1,
  0,
  10,
  10,
  1,
  8,
  0,
  65,
  0,
  253,
  15,
  253,
  98,
  11
]);
function simdSupported() {
  try {
    return typeof WebAssembly === "object" && WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}
var segmentationSupported = () => typeof WebAssembly === "object" && typeof WebAssembly.instantiate === "function";
var asset = (path) => new URL(path, document.baseURI).href;
var EXPECTED = checksums_default;
async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}
async function fetchBytes(path) {
  const res = await fetch(asset(path), { credentials: "omit", redirect: "error" });
  if (!res.ok) throw new Error("Could not load " + path + " (" + res.status + ")");
  const buffer = await res.arrayBuffer();
  const want = EXPECTED[path];
  if (!want) throw new Error("No checksum is known for " + path);
  if (!(typeof crypto === "object" && crypto.subtle)) throw new Error("This browser cannot verify downloads (HTTPS is required)");
  if (await sha256Hex(buffer) !== want) throw new Error("A downloaded component did not match its checksum: " + path);
  return buffer;
}
var loading = null;
function loadSegmenter() {
  if (!loading) {
    loading = Segmenter.create().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}
var Segmenter = class _Segmenter {
  static async create() {
    const simd = simdSupported();
    const [wasmBinary, model, glue] = await Promise.all([
      fetchBytes(simd ? "vendor/tflite/tflite-simd.wasm" : "vendor/tflite/tflite.wasm"),
      fetchBytes("vendor/models/selfie_segmentation.tflite"),
      simd ? import("./chunk-RTNSQ3WH.js") : import("./chunk-MZH6IFAX.js")
    ]);
    const tfl = await glue.default({ wasmBinary, print: () => {
    }, printErr: () => {
    } });
    tfl.HEAPU8.set(new Uint8Array(model), tfl._getModelBufferMemoryOffset());
    const rc = tfl._loadModel(model.byteLength);
    if (rc !== 0) throw new Error("Segmentation model failed to load (" + rc + ")");
    const s = new _Segmenter();
    s.tfl = tfl;
    s.simd = simd;
    s.iw = tfl._getInputWidth();
    s.ih = tfl._getInputHeight();
    s.ow = tfl._getOutputWidth();
    s.oh = tfl._getOutputHeight();
    s.oc = tfl._getOutputChannelCount();
    if (tfl._getInputChannelCount() !== 3 || s.iw < 16 || s.ow < 16) throw new Error("Unexpected model shape");
    s.inOff = tfl._getInputMemoryOffset() >> 2;
    s.outOff = tfl._getOutputMemoryOffset() >> 2;
    s.canvas = makeCanvas(s.iw, s.ih);
    s.ctx = s.canvas.getContext("2d", { willReadFrequently: true, alpha: false });
    s.ctx.imageSmoothingQuality = "medium";
    s.out = new Float32Array(s.ow * s.oh);
    log("segmenter ready", { simd, input: s.iw + "x" + s.ih, output: s.ow + "x" + s.oh + "x" + s.oc });
    return s;
  }
  /**
   * Segment a region of a source. Returns a Float32Array (ow*oh) of subject probability 0..1.
   * The returned array is reused by the next call.
   */
  run(source, sx, sy, sw, sh) {
    const { ctx, iw, ih, tfl } = this;
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, iw, ih);
    const d = ctx.getImageData(0, 0, iw, ih).data;
    let heap = tfl.HEAPF32;
    const k = 1 / 255;
    for (let i = 0, j = this.inOff, n = d.length; i < n; i += 4, j += 3) {
      heap[j] = d[i] * k;
      heap[j + 1] = d[i + 1] * k;
      heap[j + 2] = d[i + 2] * k;
    }
    tfl._runInference();
    heap = tfl.HEAPF32;
    const out = this.out;
    const o = this.outOff;
    if (this.oc === 1) {
      for (let i = 0, n = out.length; i < n; i++) out[i] = heap[o + i];
    } else {
      for (let i = 0, n = out.length; i < n; i++) {
        const a = heap[o + i * 2];
        const b = heap[o + i * 2 + 1];
        const m = Math.max(a, b);
        const ea = Math.exp(a - m);
        const eb = Math.exp(b - m);
        out[i] = eb / (ea + eb);
      }
    }
    return out;
  }
};
function boxMean(src, w, h, r, dst, tmp) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let cnt = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) {
      sum += src[row + x];
      cnt++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt;
      const add2 = x + r + 1;
      const sub = x - r;
      if (add2 < w) {
        sum += src[row + add2];
        cnt++;
      }
      if (sub >= 0) {
        sum -= src[row + sub];
        cnt--;
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) {
      sum += tmp[y * w + x];
      cnt++;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / cnt;
      const add2 = y + r + 1;
      const sub = y - r;
      if (add2 < h) {
        sum += tmp[add2 * w + x];
        cnt++;
      }
      if (sub >= 0) {
        sum -= tmp[sub * w + x];
        cnt--;
      }
    }
  }
}
function guidedFilter(I, p, w, h, r, eps) {
  const n = w * h;
  const tmp = new Float32Array(n);
  const meanI = new Float32Array(n);
  const meanP = new Float32Array(n);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  const buf = new Float32Array(n);
  boxMean(I, w, h, r, meanI, tmp);
  boxMean(p, w, h, r, meanP, tmp);
  for (let i = 0; i < n; i++) buf[i] = I[i] * I[i];
  boxMean(buf, w, h, r, a, tmp);
  for (let i = 0; i < n; i++) buf[i] = I[i] * p[i];
  boxMean(buf, w, h, r, b, tmp);
  for (let i = 0; i < n; i++) {
    const varI = a[i] - meanI[i] * meanI[i];
    const cov = b[i] - meanI[i] * meanP[i];
    const ai = cov / (varI + eps);
    a[i] = ai;
    b[i] = meanP[i] - ai * meanI[i];
  }
  boxMean(a, w, h, r, meanI, tmp);
  boxMean(b, w, h, r, meanP, tmp);
  const q = buf;
  for (let i = 0; i < n; i++) q[i] = clamp(meanI[i] * I[i] + meanP[i], 0, 1);
  return q;
}
function fitSize(w, h, long) {
  const s = Math.min(1, long / Math.max(w, h));
  return { w: Math.max(8, Math.round(w * s)), h: Math.max(8, Math.round(h * s)) };
}
function resampleMask(mask, mw, mh, tw, th) {
  const src = makeCanvas(mw, mh);
  const sctx = src.getContext("2d");
  const id = sctx.createImageData(mw, mh);
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) {
    const v = mask[i] * 255;
    id.data[j] = id.data[j + 1] = id.data[j + 2] = v;
    id.data[j + 3] = 255;
  }
  sctx.putImageData(id, 0, 0);
  const dst = makeCanvas(tw, th);
  const dctx = dst.getContext("2d", { willReadFrequently: true });
  dctx.imageSmoothingEnabled = true;
  dctx.imageSmoothingQuality = "high";
  dctx.drawImage(src, 0, 0, mw, mh, 0, 0, tw, th);
  const d = dctx.getImageData(0, 0, tw, th).data;
  const out = new Float32Array(tw * th);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = d[j] / 255;
  freeCanvas(src);
  freeCanvas(dst);
  return out;
}
var MIN_SUBJECT = 0.03;
function subjectFraction(mask) {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] > 0.6) n++;
  return n / mask.length;
}
var blurRadius = (long, strength) => Math.max(2, Math.round(long * (6e-3 + 28e-4 * clamp(strength, 1, 10))));
async function portraitStill(canvas, strength) {
  const seg = await loadSegmenter();
  const W = canvas.width;
  const H = canvas.height;
  const coarse = Float32Array.from(seg.run(canvas, 0, 0, W, H));
  const coverage = subjectFraction(coarse);
  if (coverage < MIN_SUBJECT) return { coverage, applied: false };
  await pause();
  const g = fitSize(W, H, 720);
  const gc = makeCanvas(g.w, g.h);
  const gctx = gc.getContext("2d", { willReadFrequently: true, alpha: false });
  gctx.imageSmoothingQuality = "high";
  gctx.drawImage(canvas, 0, 0, W, H, 0, 0, g.w, g.h);
  const gd = gctx.getImageData(0, 0, g.w, g.h).data;
  const I = new Float32Array(g.w * g.h);
  for (let i = 0, j = 0; i < I.length; i++, j += 4) I[i] = (0.299 * gd[j] + 0.587 * gd[j + 1] + 0.114 * gd[j + 2]) / 255;
  const p = resampleMask(coarse, seg.ow, seg.oh, g.w, g.h);
  const q = guidedFilter(I, p, g.w, g.h, Math.max(4, Math.round(g.w / 60)), 15e-4);
  for (let i = 0; i < q.length; i++) q[i] = clamp((q[i] - 0.2) / 0.6, 0, 1);
  await pause();
  const mc = makeCanvas(g.w, g.h);
  const mctx = mc.getContext("2d");
  const mid = mctx.createImageData(g.w, g.h);
  for (let i = 0, j = 0; i < q.length; i++, j += 4) {
    mid.data[j] = mid.data[j + 1] = mid.data[j + 2] = 255;
    mid.data[j + 3] = q[i] * 255;
  }
  mctx.putImageData(mid, 0, 0);
  const b = fitSize(W, H, 360);
  const bc = makeCanvas(b.w, b.h);
  const bctx = bc.getContext("2d", { willReadFrequently: true, alpha: false });
  bctx.imageSmoothingQuality = "high";
  bctx.drawImage(canvas, 0, 0, W, H, 0, 0, b.w, b.h);
  const bimg = bctx.getImageData(0, 0, b.w, b.h);
  const bd = bimg.data;
  const qs = resampleMask(q, g.w, g.h, b.w, b.h);
  const n = b.w * b.h;
  const wgt = new Float32Array(n);
  const r = new Float32Array(n);
  const gg = new Float32Array(n);
  const bb = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const wv = 1 - clamp(qs[i] * 1.6, 0, 1);
    wgt[i] = wv;
    r[i] = bd[j] * wv;
    gg[i] = bd[j + 1] * wv;
    bb[i] = bd[j + 2] * wv;
  }
  const rad = blurRadius(Math.max(b.w, b.h), strength);
  const tmp = new Float32Array(n);
  const s1 = new Float32Array(n);
  const blur3 = (arr) => {
    boxMean(arr, b.w, b.h, rad, s1, tmp);
    boxMean(s1, b.w, b.h, rad, arr, tmp);
    boxMean(arr, b.w, b.h, rad, s1, tmp);
    arr.set(s1);
  };
  blur3(wgt);
  blur3(r);
  blur3(gg);
  blur3(bb);
  const plain = new Uint8ClampedArray(bd);
  boxBlurRGBA(plain, b.w, b.h, rad, 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const wv = wgt[i];
    if (wv > 0.02) {
      bd[j] = r[i] / wv;
      bd[j + 1] = gg[i] / wv;
      bd[j + 2] = bb[i] / wv;
    } else {
      bd[j] = plain[j];
      bd[j + 1] = plain[j + 1];
      bd[j + 2] = plain[j + 2];
    }
  }
  bctx.putImageData(bimg, 0, 0);
  await pause();
  const fg = makeCanvas(W, H);
  const fctx = fg.getContext("2d");
  fctx.imageSmoothingEnabled = true;
  fctx.imageSmoothingQuality = "high";
  fctx.drawImage(mc, 0, 0, g.w, g.h, 0, 0, W, H);
  fctx.globalCompositeOperation = "source-in";
  fctx.drawImage(canvas, 0, 0);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bc, 0, 0, b.w, b.h, 0, 0, W, H);
  ctx.drawImage(fg, 0, 0);
  freeCanvas(fg);
  freeCanvas(gc);
  freeCanvas(mc);
  freeCanvas(bc);
  return { coverage, applied: true };
}
var LiveBlur = class {
  constructor(seg) {
    this.seg = seg;
    this.mask = makeCanvas(seg.ow, seg.oh);
    this.mctx = this.mask.getContext("2d");
    this.mimg = this.mctx.createImageData(seg.ow, seg.oh);
    this.ema = null;
    this.base = makeCanvas(2, 2);
    this.s1 = makeCanvas(2, 2);
    this.s2 = makeCanvas(2, 2);
    this.s3 = makeCanvas(2, 2);
    this.frame = 0;
    this.coverage = 0;
    this.active = false;
  }
  reset() {
    this.ema = null;
    this.frame = 0;
  }
  _updateMask(video2, crop) {
    const m = this.seg.run(video2, crop.sx, crop.sy, crop.sw, crop.sh);
    const n = m.length;
    if (!this.ema) {
      this.ema = new Float32Array(n);
      this.ema.set(m);
    }
    const ema = this.ema;
    const d = this.mimg.data;
    let strong = 0;
    for (let i = 0, j = 3; i < n; i++, j += 4) {
      const e = ema[i] = ema[i] * 0.4 + m[i] * 0.6;
      if (e > 0.6) strong++;
      d[j] = clamp((e - 0.3) * 2.5, 0, 1) * 255;
    }
    this.coverage = strong / n;
    if (this.active) this.active = this.coverage >= MIN_SUBJECT * 0.6;
    else this.active = this.coverage >= MIN_SUBJECT;
    this.mctx.putImageData(this.mimg, 0, 0);
  }
  /**
   * @param {CanvasRenderingContext2D} ctx destination (canvas must have an alpha channel)
   * @param {{sx:number, sy:number, sw:number, sh:number}} crop region of the video to show
   * @param {{mirror?: boolean, strength?: number, segEvery?: number}} o
   */
  render(ctx, W, H, video2, crop, o = {}) {
    const size = (c, w, h, alpha) => {
      w = Math.max(2, Math.round(w));
      h = Math.max(2, Math.round(h));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const x = c.getContext("2d", { alpha: !!alpha });
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = "medium";
      return x;
    };
    const xb = size(this.base, W, H);
    xb.drawImage(video2, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, W, H);
    const segEvery = o.segEvery || 1;
    if (this.frame % segEvery === 0 || !this.ema) this._updateMask(this.base, { sx: 0, sy: 0, sw: W, sh: H });
    this.frame++;
    if (!this.active) {
      ctx.save();
      if (o.mirror) {
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(this.base, 0, 0);
      ctx.restore();
      return;
    }
    const long = Math.max(W, H);
    const div = 8 + clamp(o.strength ?? 6, 1, 10) * 2.6;
    const k1 = Math.max(1, long / 320);
    const x1 = size(this.s1, W / k1, H / k1);
    x1.drawImage(this.base, 0, 0, W, H, 0, 0, this.s1.width, this.s1.height);
    const x2 = size(this.s2, W / div, H / div);
    x2.drawImage(this.s1, 0, 0, this.s1.width, this.s1.height, 0, 0, this.s2.width, this.s2.height);
    const x3 = size(this.s3, this.s2.width * 4, this.s2.height * 4);
    x3.drawImage(this.s2, 0, 0, this.s2.width, this.s2.height, 0, 0, this.s3.width, this.s3.height);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "medium";
    if (o.mirror) {
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
    }
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(this.mask, 0, 0, this.mask.width, this.mask.height, 0, 0, W, H);
    ctx.globalCompositeOperation = "source-in";
    ctx.drawImage(this.base, 0, 0);
    ctx.globalCompositeOperation = "destination-over";
    ctx.drawImage(this.s3, 0, 0, this.s3.width, this.s3.height, 0, 0, W, H);
    ctx.restore();
  }
  dispose() {
    freeCanvas(this.mask);
    freeCanvas(this.base);
    freeCanvas(this.s1);
    freeCanvas(this.s2);
    freeCanvas(this.s3);
    this.ema = null;
  }
};

// src/motion.js
function downsample(src, w, h, f) {
  const ow = Math.floor(w / f);
  const oh = Math.floor(h / f);
  const out = new Float32Array(ow * oh);
  const inv = 1 / (f * f);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) {
        const row = (y * f + j) * w + x * f;
        for (let i = 0; i < f; i++) s += src[row + i];
      }
      out[y * ow + x] = s * inv;
    }
  }
  return { data: out, w: ow, h: oh };
}
function grayFromRGBA(rgba, w, h, f = 1) {
  const ow = Math.floor(w / f);
  const oh = Math.floor(h / f);
  const out = new Float32Array(ow * oh);
  if (f === 1) {
    for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    return { data: out, w: ow, h: oh };
  }
  const inv = 1 / (f * f);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) {
        let p = ((y * f + j) * w + x * f) * 4;
        for (let i = 0; i < f; i++, p += 4) s += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      }
      out[y * ow + x] = s * inv;
    }
  }
  return { data: out, w: ow, h: oh };
}
function sad(ref, cur, w, h, dx, dy, mx, my, step2) {
  let sum = 0;
  let n = 0;
  for (let y = my; y < h - my; y += step2) {
    const r = y * w;
    const c = (y + dy) * w + dx;
    for (let x = mx; x < w - mx; x += step2) {
      const d = ref[r + x] - cur[c + x];
      sum += d * d;
      n++;
    }
  }
  return n ? sum / n : Infinity;
}
function searchShift(ref, cur, w, h, cx, cy, rx, ry, step2 = 1) {
  const mx = Math.min(Math.floor(w / 2) - 2, Math.abs(cx) + rx + 1);
  const my = Math.min(Math.floor(h / 2) - 2, Math.abs(cy) + ry + 1);
  let best = Infinity;
  let bx = cx;
  let by = cy;
  const gw = rx * 2 + 1;
  const grid = new Float32Array(gw * (ry * 2 + 1));
  for (let dy = cy - ry; dy <= cy + ry; dy++) {
    for (let dx = cx - rx; dx <= cx + rx; dx++) {
      let s;
      if (Math.abs(dx) > mx || Math.abs(dy) > my) s = Infinity;
      else s = sad(ref, cur, w, h, dx, dy, mx, my, step2);
      grid[(dy - cy + ry) * gw + (dx - cx + rx)] = s;
      if (s < best) {
        best = s;
        bx = dx;
        by = dy;
      }
    }
  }
  return { dx: bx, dy: by, score: best, grid, gw, rx, ry, cx, cy };
}
function subPixel(res) {
  const { grid, gw, rx, ry, cx, cy } = res;
  const ix = res.dx - cx + rx;
  const iy = res.dy - cy + ry;
  const gh = ry * 2 + 1;
  if (ix < 1 || iy < 1 || ix > gw - 2 || iy > gh - 2) return { dx: res.dx, dy: res.dy };
  const at = (x, y) => grid[(iy + y) * gw + ix + x];
  const c = at(0, 0);
  const l = at(-1, 0);
  const r = at(1, 0);
  const u = at(0, -1);
  const d = at(0, 1);
  const ul = at(-1, -1);
  const ur = at(1, -1);
  const dl = at(-1, 1);
  const dr = at(1, 1);
  if (![l, r, u, d, ul, ur, dl, dr].every(Number.isFinite)) return { dx: res.dx, dy: res.dy };
  const fxx = l - 2 * c + r;
  const fyy = u - 2 * c + d;
  const fxy = (dr - ur - dl + ul) / 4;
  const fx2 = (r - l) / 2;
  const fy = (d - u) / 2;
  const det = fxx * fyy - fxy * fxy;
  let ox = 0;
  let oy = 0;
  if (det > 1e-9 && fxx > 0 && fyy > 0) {
    ox = -(fyy * fx2 - fxy * fy) / det;
    oy = -(fxx * fy - fxy * fx2) / det;
  } else {
    if (fxx > 1e-9) ox = -fx2 / fxx;
    if (fyy > 1e-9) oy = -fy / fyy;
  }
  const lim = 0.75;
  ox = Math.max(-lim, Math.min(lim, ox));
  oy = Math.max(-lim, Math.min(lim, oy));
  return { dx: res.dx + ox, dy: res.dy + oy };
}
function estimateShift(ref, cur, w, h, o) {
  const f = o.coarse || 4;
  const a = downsample(ref, w, h, f);
  const b = downsample(cur, w, h, f);
  const hint = o.hint || { dx: 0, dy: 0 };
  const c = searchShift(
    a.data,
    b.data,
    a.w,
    a.h,
    Math.round(hint.dx / f),
    Math.round(hint.dy / f),
    Math.ceil(o.rx / f),
    Math.ceil(o.ry / f),
    1
  );
  const step2 = w * h > 6e4 ? 2 : 1;
  const fine = searchShift(ref, cur, w, h, c.dx * f, c.dy * f, f, f, step2);
  const sp = subPixel(fine);
  const mx = Math.min(Math.floor(w / 2) - 2, Math.abs(fine.dx) + 2);
  const my = Math.min(Math.floor(h / 2) - 2, Math.abs(fine.dy) + 2);
  const flat = sad(ref, cur, w, h, 0, 0, mx, my, step2);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < fine.grid.length; i++) {
    if (Number.isFinite(fine.grid[i])) {
      sum += fine.grid[i];
      n++;
    }
  }
  const mean = n ? sum / n : fine.score;
  return { dx: sp.dx, dy: sp.dy, ix: fine.dx, iy: fine.dy, score: fine.score, flat, mean, contrast: mean - fine.score };
}

// src/pano.js
var MAX_PIXELS = 155e5;
var FEATHER = 28;
var Pano = class {
  /**
   * @param {HTMLVideoElement} video
   * @param {{onProgress?: Function, onWarn?: Function, onAutoStop?: Function}} hooks
   */
  constructor(video2, hooks2 = {}) {
    this.video = video2;
    this.hooks = hooks2;
    this.loop = null;
    this.running = false;
  }
  start() {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh) throw new Error("Camera not ready");
    this.vw = vw;
    this.vh = vh;
    this.H = even(Math.min(vh, 1440));
    this.s = this.H / vh;
    this.fw = Math.round(vw * this.s);
    this.maxW = Math.max(this.fw * 2, Math.min(16e3, Math.floor(MAX_PIXELS / this.H)));
    this.canvas = makeCanvas(this.maxW, this.H);
    this.ctx = this.canvas.getContext("2d", { alpha: false });
    this.ctx.imageSmoothingQuality = "high";
    this.ctx.fillStyle = "#000";
    this.ctx.fillRect(0, 0, this.maxW, this.H);
    const gs = 320 / Math.max(vw, vh);
    this.gw = Math.max(32, Math.round(vw * gs));
    this.gh = Math.max(32, Math.round(vh * gs));
    this.k = this.fw / this.gw;
    this.gc = makeCanvas(this.gw, this.gh);
    this.gctx = this.gc.getContext("2d", { willReadFrequently: true, alpha: false });
    this.first = makeCanvas(this.fw, this.H);
    this.first.getContext("2d", { alpha: false }).drawImage(v, 0, 0, vw, vh, 0, 0, this.fw, this.H);
    this.ref = this._gray();
    this.refX = 0;
    this.refY = 0;
    this.hint = { dx: 0, dy: 0 };
    this.camX = 0;
    this.camY = 0;
    this.dir = 0;
    this.ox = 0;
    this.painted = 0;
    this.minY = 0;
    this.maxY = 0;
    this.farthest = 0;
    this.bad = 0;
    this.frames = 0;
    this.running = true;
    this.loop = new FrameLoop(v, () => this._frame()).start();
    return this;
  }
  _gray() {
    this.gctx.drawImage(this.video, 0, 0, this.vw, this.vh, 0, 0, this.gw, this.gh);
    return grayFromRGBA(this.gctx.getImageData(0, 0, this.gw, this.gh).data, this.gw, this.gh, 1).data;
  }
  /** Paste pano-scale frame columns [c0, c1) at canvas x `X`, fading in over the leading `feather` px. */
  _paste(c0, c1, X, featherSide) {
    c0 = clamp(c0, 0, this.fw);
    c1 = clamp(c1, 0, this.fw);
    if (c1 - c0 < 1) return;
    const { ctx, video: video2, s, H } = this;
    const y = this.camY;
    const draw = (a, b, alpha) => {
      if (b - a <= 0) return;
      ctx.globalAlpha = alpha;
      ctx.drawImage(video2, a / s, 0, (b - a) / s, this.vh, X + (a - c0), y, b - a, H);
    };
    const f = Math.min(FEATHER, (c1 - c0) / 2);
    const N2 = 7;
    if (featherSide === "left") {
      for (let i = 0; i < N2; i++) draw(c0 + f * i / N2, c0 + f * (i + 1) / N2, (i + 0.5) / N2);
      draw(c0 + f, c1, 1);
    } else if (featherSide === "right") {
      draw(c0, c1 - f, 1);
      for (let i = 0; i < N2; i++) draw(c1 - f + f * i / N2, c1 - f + f * (i + 1) / N2, 1 - (i + 0.5) / N2);
    } else draw(c0, c1, 1);
    ctx.globalAlpha = 1;
    this.minY = Math.min(this.minY, y);
    this.maxY = Math.max(this.maxY, y);
  }
  _frame() {
    if (!this.running) return;
    const v = this.video;
    if (v.videoWidth !== this.vw || v.videoHeight !== this.vh) {
      this.hooks.onAutoStop && this.hooks.onAutoStop("rotated");
      return;
    }
    this.frames++;
    const cur = this._gray();
    const rx = Math.round(this.gw * 0.14);
    const ry = Math.round(this.gh * 0.07);
    const est = estimateShift(this.ref, cur, this.gw, this.gh, { rx, ry, coarse: 4, hint: this.hint });
    const reliable = est.contrast > 8 && est.score < est.mean * 0.7;
    if (!reliable) {
      this.bad++;
      if (this.bad === 12) this.hooks.onWarn && this.hooks.onWarn("Slow down: not enough detail to track");
      return;
    }
    this.bad = 0;
    this.hint = { dx: est.dx, dy: est.dy };
    this.camX = this.refX - est.dx * this.k;
    this.camY = this.refY - est.dy * this.k;
    if (Math.abs(est.dx) > this.gw * 0.1 || Math.abs(est.dy) > this.gh * 0.05) {
      this.ref = cur;
      this.refX = this.camX;
      this.refY = this.camY;
      this.hint = { dx: 0, dy: 0 };
    }
    const { fw } = this;
    if (!this.dir) {
      if (Math.abs(this.camX) < fw * 0.05) return;
      this.dir = this.camX > 0 ? 1 : -1;
      this.ox = this.dir > 0 ? 0 : this.maxW - fw;
      this.ctx.drawImage(this.first, this.ox, 0);
      freeCanvas(this.first);
      this.first = null;
      this.painted = this.ox + fw / 2;
    }
    const Xf = this.ox + this.camX;
    const Xc = Xf + fw / 2;
    if (this.dir > 0) {
      this.farthest = Math.max(this.farthest, this.camX);
      if (Xc > this.painted + 2) {
        const from = this.painted - FEATHER;
        if (from - Xf < -1) this.hooks.onWarn && this.hooks.onWarn("Too fast: slow down");
        this._paste(from - Xf, fw / 2, Math.max(from, Xf), "left");
        this.painted = Xc;
      }
      if (Xf + fw >= this.maxW - 1) this.hooks.onAutoStop && this.hooks.onAutoStop("full");
      else if (this.camX < this.farthest - fw * 0.6) this.hooks.onAutoStop && this.hooks.onAutoStop("reversed");
    } else {
      this.farthest = Math.min(this.farthest, this.camX);
      if (Xc < this.painted - 2) {
        const to = this.painted + FEATHER;
        if (to - Xf > fw + 1) this.hooks.onWarn && this.hooks.onWarn("Too fast: slow down");
        this._paste(fw / 2, to - Xf, Xc, "right");
        this.painted = Xc;
      }
      if (Xf <= 1) this.hooks.onAutoStop && this.hooks.onAutoStop("full");
      else if (this.camX > this.farthest + fw * 0.6) this.hooks.onAutoStop && this.hooks.onAutoStop("reversed");
    }
    if (this.hooks.onProgress && this.frames % 2 === 0) {
      const span = this.extent();
      this.hooks.onProgress({ dir: this.dir, frac: (span.x1 - span.x0) / this.maxW, drift: this.camY / this.H, ...span });
    }
  }
  /** Painted region of the pano canvas so far. */
  extent() {
    if (!this.dir) return { x0: 0, x1: this.fw };
    return this.dir > 0 ? { x0: 0, x1: this.painted } : { x0: this.painted, x1: this.maxW };
  }
  /**
   * Finish the sweep. Returns the stitched canvas, or null if the camera never really moved.
   */
  stop() {
    if (!this.running) return null;
    this.running = false;
    if (this.loop) this.loop.stop();
    freeCanvas(this.gc);
    if (!this.dir) {
      freeCanvas(this.canvas);
      if (this.first) freeCanvas(this.first);
      return null;
    }
    const { fw, H } = this;
    const Xf = this.ox + this.camX;
    let x0;
    let x1;
    try {
      if (this.dir > 0) {
        const from = this.painted - FEATHER;
        this._paste(from - Xf, fw, Math.max(from, Xf), "left");
        x0 = 0;
        x1 = Math.min(this.maxW, Math.round(Xf + fw));
      } else {
        const to = this.painted + FEATHER;
        this._paste(0, to - Xf, Math.max(0, Xf), "right");
        x0 = Math.max(0, Math.round(Xf));
        x1 = this.maxW;
      }
    } catch (e) {
      log("pano final strip", e);
      const span = this.extent();
      x0 = Math.round(span.x0);
      x1 = Math.round(span.x1);
    }
    let top = Math.ceil(Math.max(0, this.maxY));
    let bottom = Math.floor(H + Math.min(0, this.minY));
    if (bottom - top < H * 0.4) {
      top = 0;
      bottom = H;
    }
    const w = even(x1 - x0) - 2 > 16 ? even(x1 - x0 - 2) : 16;
    const h = even(bottom - top - 2);
    const out = makeCanvas(w, h);
    out.getContext("2d", { alpha: false }).drawImage(this.canvas, x0 + 1, top + 1, w, h, 0, 0, w, h);
    freeCanvas(this.canvas);
    this.canvas = null;
    log("pano done", { w, h, frames: this.frames, dir: this.dir });
    return out;
  }
  abort() {
    this.running = false;
    if (this.loop) this.loop.stop();
    freeCanvas(this.canvas);
    freeCanvas(this.gc);
    if (this.first) freeCanvas(this.first);
  }
};

// src/night.js
var MAX_PIXELS2 = 5e6;
function noiseThreshold(ref, cur, W, H, dx, dy) {
  const diffs = [];
  const stepX = Math.max(7, Math.floor(W / 90));
  const stepY = Math.max(7, Math.floor(H / 70));
  for (let y = Math.max(0, -dy) + 4; y < Math.min(H, H - dy) - 4; y += stepY) {
    for (let x = Math.max(0, -dx) + 4; x < Math.min(W, W - dx) - 4; x += stepX) {
      const a = ref[(y * W + x) * 4 + 1];
      const b = cur[((y + dy) * W + x + dx) * 4 + 1];
      diffs.push(Math.abs(a - b));
    }
  }
  if (!diffs.length) return 30;
  diffs.sort((a, b) => a - b);
  const sigma = 1.4826 * diffs[diffs.length >> 1];
  return clamp(Math.round(3.5 * sigma + 8), 14, 90);
}
function accumulate(acc, cnt, ref, cur, W, H, dx, dy, T) {
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(H, H - dy);
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(W, W - dx);
  for (let y = y0; y < y1; y++) {
    let i = (y * W + x0) * 4;
    let j = ((y + dy) * W + x0 + dx) * 4;
    let p = (y * W + x0) * 3;
    let c = y * W + x0;
    for (let x = x0; x < x1; x++, i += 4, j += 4, p += 3, c++) {
      let d = cur[j + 1] - ref[i + 1];
      if (d < 0) d = -d;
      if (d <= T) {
        acc[p] += cur[j];
        acc[p + 1] += cur[j + 1];
        acc[p + 2] += cur[j + 2];
        cnt[c]++;
      }
    }
  }
}
function finish(acc, cnt, W, H) {
  const n = W * H;
  const hist = new Uint32Array(256);
  let total = 0;
  let sum = 0;
  for (let c = 0; c < n; c += 13) {
    const p = c * 3;
    const k = cnt[c];
    const l = Math.min(255, Math.round((0.299 * acc[p] + 0.587 * acc[p + 1] + 0.114 * acc[p + 2]) / k));
    hist[l]++;
    total++;
    sum += l;
  }
  let run = 0;
  let p99 = 255;
  for (let i = 0; i < 256; i++) {
    run += hist[i];
    if (run >= total * 0.99) {
      p99 = i;
      break;
    }
  }
  const mean = sum / Math.max(1, total);
  const gain = clamp(215 / Math.max(p99, 8), 1, 3.2);
  const lifted = Math.min(255, mean * gain);
  const gamma = lifted < 80 ? clamp(Math.log(95 / 255) / Math.log(Math.max(lifted, 4) / 255), 0.62, 1) : 1;
  const lut = new Uint8ClampedArray(4096);
  for (let i = 0; i < 4096; i++) {
    const x = Math.min(1, i / 16 * gain / 255);
    lut[i] = Math.round(255 * Math.pow(x, gamma));
  }
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d", { alpha: false });
  const strip = Math.max(16, Math.floor(15e5 / W));
  for (let y = 0; y < H; y += strip) {
    const h = Math.min(strip, H - y);
    const img = ctx.createImageData(W, h);
    const d = img.data;
    let c = y * W;
    let p = c * 3;
    for (let i = 0, m = W * h * 4; i < m; i += 4, c++, p += 3) {
      const k = 16 / cnt[c];
      d[i] = lut[Math.min(4095, acc[p] * k | 0)];
      d[i + 1] = lut[Math.min(4095, acc[p + 1] * k | 0)];
      d[i + 2] = lut[Math.min(4095, acc[p + 2] * k | 0)];
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, y);
  }
  log("night finish", { gain: +gain.toFixed(2), gamma: +gamma.toFixed(2), mean: Math.round(mean), p99 });
  return canvas;
}
async function captureNight(o) {
  const { video: video2, camera: camera2 } = o;
  const count2 = o.count || 10;
  const slow = await camera2.setFrameRate(5);
  if (slow) await sleep(900);
  let acc = null;
  let cnt = null;
  let ref = null;
  let refGray = null;
  let W = 0;
  let H = 0;
  let T = 30;
  let used = 0;
  try {
    for (let k = 0; k < count2; k++) {
      if (o.cancelled && o.cancelled()) break;
      await nextFrame(video2, slow ? 700 : 250);
      if (!slow && k) await sleep(110);
      const vw = video2.videoWidth;
      const vh = video2.videoHeight;
      if (!vw || !vh) continue;
      const c = grab(video2, vw, vh, { ar: o.ar, zoom: o.zoom, mirror: o.mirror, maxPixels: MAX_PIXELS2, readback: true });
      if (k > 0 && used > 0 && (c.width !== W || c.height !== H)) {
        freeCanvas(c);
        continue;
      }
      const cur = c.getContext("2d", { alpha: false }).getImageData(0, 0, c.width, c.height).data;
      if (used === 0) {
        W = c.width;
        H = c.height;
        ref = cur;
        refGray = grayFromRGBA(cur, W, H, 4);
        acc = new Uint16Array(W * H * 3);
        cnt = new Uint8Array(W * H).fill(1);
        for (let i = 0, p = 0; p < acc.length; i += 4, p += 3) {
          acc[p] = cur[i];
          acc[p + 1] = cur[i + 1];
          acc[p + 2] = cur[i + 2];
        }
      } else {
        const g = grayFromRGBA(cur, W, H, 4);
        const est = estimateShift(refGray.data, g.data, g.w, g.h, {
          rx: Math.round(g.w * 0.05),
          ry: Math.round(g.h * 0.05),
          coarse: 4
        });
        const good = est.score <= est.flat;
        const dx = good ? Math.round(est.dx * 4) : 0;
        const dy = good ? Math.round(est.dy * 4) : 0;
        if (used === 1) T = noiseThreshold(ref, cur, W, H, dx, dy);
        accumulate(acc, cnt, ref, cur, W, H, dx, dy, T);
      }
      freeCanvas(c);
      used++;
      o.onProgress && o.onProgress(k + 1, count2);
      await sleep(0);
    }
  } finally {
    if (slow) await camera2.setFrameRate(o.restoreFps || 30);
  }
  if (!used) throw new Error("Camera not ready");
  log("night stack", { frames: used, W, H, T, slow });
  return { canvas: finish(acc, cnt, W, H), used };
}

// src/qr.js
var SCAN_EVERY_MS = 600;
var lib = null;
var loadLib = () => lib || (lib = import("./chunk-DNQ2KKUG.js").then((m) => m.default || m));
function safeLink(text) {
  if (typeof text !== "string" || text.length > 2048) return null;
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname || url.username || url.password) return null;
  return url;
}
var QrScanner = class {
  /**
   * @param {HTMLVideoElement} video
   * @param {(text: string | null) => void} onResult called with the decoded text, or null when it leaves view
   * @param {{idle?: () => boolean}} [opts] idle: scanning is skipped while this returns false
   */
  constructor(video2, onResult, opts = {}) {
    this.video = video2;
    this.onResult = onResult;
    this.idle = opts.idle || (() => true);
    this.timer = 0;
    this.active = false;
    this.last = null;
    this.lastSeen = 0;
    this.canvas = makeCanvas(2, 2);
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true, alpha: false });
  }
  start() {
    if (this.active) return;
    this.active = true;
    const tick = async () => {
      if (!this.active) return;
      try {
        await this._scan();
      } catch (e) {
        log("qr", e);
      }
      if (this.active) this.timer = setTimeout(tick, SCAN_EVERY_MS);
    };
    this.timer = setTimeout(tick, 600);
  }
  stop() {
    this.active = false;
    clearTimeout(this.timer);
    if (this.last !== null) {
      this.last = null;
      this.onResult(null);
    }
  }
  async _scan() {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh || document.hidden) return;
    if (!this.idle()) return;
    const jsQR = await loadLib();
    if (!this.active) return;
    const s = Math.min(1, 480 / Math.max(vw, vh));
    const w = Math.max(64, Math.round(vw * s));
    const h = Math.max(64, Math.round(vh * s));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.drawImage(v, 0, 0, vw, vh, 0, 0, w, h);
    const img = this.ctx.getImageData(0, 0, w, h);
    const res = jsQR(img.data, w, h, { inversionAttempts: "dontInvert" });
    const now = performance.now();
    const text = res && typeof res.data === "string" && res.data.length ? res.data.slice(0, 2048) : null;
    if (text) {
      this.lastSeen = now;
      if (text !== this.last) {
        this.last = text;
        this.onResult(text);
      }
    } else if (this.last !== null && now - this.lastSeen > 2500) {
      this.last = null;
      this.onResult(null);
    }
  }
};

// src/level.js
function rollFromOrientation(beta, gamma, screenAngle2 = 0) {
  if (beta == null || gamma == null) return null;
  const b = beta * Math.PI / 180;
  const g = gamma * Math.PI / 180;
  const gx = Math.sin(g) * Math.cos(b);
  const gy = -Math.sin(b);
  if (Math.hypot(gx, gy) < 0.35) return null;
  let roll = Math.atan2(gx, -gy) * 180 / Math.PI + screenAngle2;
  roll = ((roll + 180) % 360 + 360) % 360 - 180;
  return roll;
}
function screenAngle() {
  if (typeof screen !== "undefined" && screen.orientation && typeof screen.orientation.angle === "number") {
    return screen.orientation.angle;
  }
  return typeof window.orientation === "number" ? window.orientation : 0;
}
var Level = class _Level {
  /** @param {(roll: number | null) => void} onRoll */
  constructor(onRoll) {
    this.onRoll = onRoll;
    this.active = false;
    this.smooth = null;
    this.handler = (e) => {
      const r = rollFromOrientation(e.beta, e.gamma, screenAngle());
      if (r == null) {
        this.smooth = null;
        this.onRoll(null);
        return;
      }
      if (this.smooth == null) this.smooth = r;
      else {
        let d = r - this.smooth;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        this.smooth += d * 0.35;
      }
      this.onRoll(this.smooth);
    };
  }
  static supported() {
    return typeof DeviceOrientationEvent !== "undefined";
  }
  /** Must be called from a user gesture on iOS. Resolves true when readings will arrive. */
  async enable() {
    if (!_Level.supported()) return false;
    if (this.active) return true;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === "function") {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== "granted") return false;
      }
    } catch {
      return false;
    }
    window.addEventListener("deviceorientation", this.handler);
    this.active = true;
    return true;
  }
  disable() {
    if (!this.active) return;
    window.removeEventListener("deviceorientation", this.handler);
    this.active = false;
    this.smooth = null;
    this.onRoll(null);
  }
};

// src/sysstill.js
var systemStillSupported = () => typeof window.ImageCapture === "function";
var N = 32;
var TRANSFORMS = [];
for (const flip of [false, true]) for (const rot of [0, 90, 180, 270]) TRANSFORMS.push({ rot, flip });
function transformSquare(src, t) {
  const out = new Float32Array(N * N);
  for (let Y = 0; Y < N; Y++) {
    for (let X = 0; X < N; X++) {
      let x;
      let y;
      if (t.rot === 0) {
        x = X;
        y = Y;
      } else if (t.rot === 90) {
        x = Y;
        y = N - 1 - X;
      } else if (t.rot === 180) {
        x = N - 1 - X;
        y = N - 1 - Y;
      } else {
        x = N - 1 - Y;
        y = X;
      }
      if (t.flip) x = N - 1 - x;
      out[Y * N + X] = src[y * N + x];
    }
  }
  return out;
}
function zncc(a, b) {
  let ma = 0;
  let mb = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db2 = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db2 += y * y;
  }
  return da > 1e-6 && db2 > 1e-6 ? num / Math.sqrt(da * db2) : 0;
}
function matchOrientation(frameGray, photoGray, sameShape) {
  const scored = TRANSFORMS.filter((t) => (t.rot === 90 || t.rot === 270) !== sameShape).map((t) => ({
    t,
    c: zncc(frameGray, transformSquare(photoGray, t))
  }));
  scored.sort((a, b) => b.c - a.c);
  const best = scored[0];
  const second = scored[1];
  return {
    t: best.t,
    best: best.c,
    second: second ? second.c : -1,
    confident: best.c >= 0.5 && best.c - (second ? second.c : -1) >= 0.07
  };
}
var memKey = (front, portrait) => "cam.sys." + (front ? "f" : "b") + (portrait ? "p" : "l");
function remember(front, portrait, t) {
  try {
    localStorage.setItem(memKey(front, portrait), t.rot + (t.flip ? "f" : ""));
  } catch {
  }
}
function recall(front, portrait) {
  try {
    const v = localStorage.getItem(memKey(front, portrait));
    const m = v && /^(0|90|180|270)(f?)$/.exec(v);
    return m ? { rot: Number(m[1]), flip: m[2] === "f" } : null;
  } catch {
    return null;
  }
}
function orient(img, iw, ih, t) {
  const swap = t.rot === 90 || t.rot === 270;
  const c = makeCanvas(swap ? ih : iw, swap ? iw : ih);
  const ctx = c.getContext("2d", { alpha: false });
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(t.rot * Math.PI / 180);
  if (t.flip) ctx.scale(-1, 1);
  ctx.drawImage(img, -iw / 2, -ih / 2);
  return c;
}
async function systemStill(o) {
  const { camera: camera2, video: video2 } = o;
  const track = camera2.track;
  if (!systemStillSupported() || !track || track.readyState !== "live") return null;
  const vw = video2.videoWidth;
  const vh = video2.videoHeight;
  if (!vw || !vh) return null;
  const frameGray = graySquare(video2, vw, vh, N);
  let blob;
  try {
    blob = await camera2.exclusive(() => {
      const ic = new window.ImageCapture(track);
      const settings = {};
      if (camera2.hasTorch) settings.fillLightMode = o.flash === "on" ? "flash" : o.flash === "auto" ? "auto" : "off";
      return withTimeout(ic.takePhoto(settings), 6e3, "System capture");
    });
  } catch (e) {
    log("takePhoto failed", e);
    return null;
  }
  if (!blob || blob.size < 2e3) return null;
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  try {
    await img.decode();
  } catch (e) {
    URL.revokeObjectURL(url);
    log("system photo decode", e);
    return null;
  }
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const sameShape = iw >= ih === vw >= vh;
  const photoGray = graySquare(img, iw, ih, N);
  const m = matchOrientation(frameGray, photoGray, sameShape);
  const portrait = vh > vw;
  let t = m.t;
  if (m.confident) remember(camera2.front, portrait, t);
  else {
    const known = recall(camera2.front, portrait);
    if (!known || (known.rot === 90 || known.rot === 270) === sameShape) {
      log("system photo orientation unclear", { best: m.best, second: m.second });
      URL.revokeObjectURL(url);
      return null;
    }
    t = known;
  }
  log("system photo", { iw, ih, t, best: +m.best.toFixed(2), second: +m.second.toFixed(2) });
  return { blob, img, w: iw, h: ih, t, release: () => URL.revokeObjectURL(url) };
}

// src/gallery.js
var urls = /* @__PURE__ */ new Set();
function blobUrl(blob) {
  const u = URL.createObjectURL(blob);
  urls.add(u);
  return u;
}
function freeUrls() {
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls.clear();
}
var items = [];
var index = -1;
var onChange = () => {
};
var pending = () => 0;
var stageUrl = null;
var stale = false;
var NOTE_DISK = "Kept only on this device, inside this app. Captures you have not saved to Photos are removed after 24 hours.";
var NOTE_MEMORY = "Storage is not responding, so these are kept in memory and will be gone when the app closes. Save the ones you want to Photos now.";
function initGallery(hooks2) {
  onChange = hooks2.onChange || onChange;
  pending = hooks2.pending || pending;
  $("galclose").addEventListener("click", closeGallery);
  $("galclear").addEventListener("click", clearAll);
  $("viewback").addEventListener("click", () => closeViewer(true));
  $("viewdel").addEventListener("click", deleteCurrent);
  $("viewsave").addEventListener("click", saveCurrent);
  $("viewprev").addEventListener("click", () => step(-1));
  $("viewnext").addEventListener("click", () => step(1));
}
var galleryOpen = () => !$("gallery").hidden || !$("viewer").hidden;
function badgeFor(rec) {
  if (rec.type === "video") {
    const label = rec.mode && rec.mode !== "video" ? (MODE_LABEL[rec.mode] || "").toLowerCase() + " " : "";
    return label + fmtTime(rec.duration || 0);
  }
  if (rec.mode && rec.mode !== "photo" && MODE_LABEL[rec.mode]) return MODE_LABEL[rec.mode].toLowerCase();
  return "";
}
var renderSeq = 0;
async function renderGrid() {
  const seq = ++renderSeq;
  stale = false;
  let list;
  try {
    list = await all();
  } catch (e) {
    list = [];
    log("gallery", e);
  }
  if (seq !== renderSeq || $("gallery").hidden) return;
  items = list;
  freeUrls();
  const grid = $("galgrid");
  grid.textContent = "";
  const developing = pending();
  $("galtitle").textContent = items.length ? "Gallery (" + items.length + ")" : "Gallery";
  $("galclear").disabled = !items.length;
  $("galnote").textContent = status().mode === "memory" ? NOTE_MEMORY : NOTE_DISK;
  if (!items.length && !developing) {
    grid.append(el("div", { class: "empty", text: "Nothing captured yet" }));
    return;
  }
  const frag = document.createDocumentFragment();
  for (let i = 0; i < Math.min(developing, 6); i++) {
    frag.append(el("div", { class: "tile developing", "aria-label": "Being processed" }, el("i", { class: "spin small" })));
  }
  items.forEach((rec, i) => {
    const tile = el("button", { class: "tile", "aria-label": (rec.type === "video" ? "Video " : "Photo ") + (i + 1) });
    const thumb = thumbOf(rec);
    if (thumb) {
      const img = el("img", { alt: "", loading: "lazy", decoding: "async" });
      img.src = blobUrl(thumb);
      tile.append(img);
    }
    const badge = badgeFor(rec);
    if (badge) tile.append(el("span", { class: "badge", text: badge }));
    tile.addEventListener("click", () => openViewer(i));
    frag.append(tile);
  });
  grid.append(frag);
}
async function openGallery() {
  $("gallery").hidden = false;
  retry();
  await renderGrid();
  sweep().catch((e) => log("sweep", e));
}
function galleryChanged() {
  if ($("gallery").hidden) return;
  if (!$("viewer").hidden) {
    stale = true;
    return;
  }
  renderGrid();
}
function closeGallery() {
  closeViewer(false);
  $("gallery").hidden = true;
  $("galgrid").textContent = "";
  freeUrls();
  items = [];
}
function clearStage() {
  const stage = $("viewstage");
  const v = stage.querySelector("video");
  if (v) {
    try {
      v.pause();
      v.removeAttribute("src");
      v.load();
    } catch {
    }
  }
  stage.textContent = "";
  if (stageUrl) {
    URL.revokeObjectURL(stageUrl);
    stageUrl = null;
  }
}
function openViewer(i) {
  if (i < 0 || i >= items.length) return;
  index = i;
  const rec = items[i];
  clearStage();
  stageUrl = URL.createObjectURL(rec.blob);
  const stage = $("viewstage");
  if (rec.type === "image") {
    stage.append(el("img", { src: stageUrl, alt: "Captured photo" }));
  } else {
    const v = el("video", { controls: true, playsInline: true, loop: true });
    v.setAttribute("playsinline", "");
    v.src = stageUrl;
    stage.append(v);
    v.play().catch(() => {
    });
  }
  const when = new Date(rec.created);
  const parts = [when.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })];
  if (rec.w && rec.h) parts.push(rec.w + "\xD7" + rec.h);
  parts.push(fmtBytes(rec.blob.size));
  $("viewinfo").textContent = parts.join(" \xB7 ");
  $("viewprev").disabled = i === 0;
  $("viewnext").disabled = i === items.length - 1;
  $("viewsave").disabled = false;
  $("viewer").hidden = false;
}
function closeViewer(refresh) {
  if ($("viewer").hidden) return;
  $("viewer").hidden = true;
  clearStage();
  index = -1;
  if ((refresh || stale) && !$("gallery").hidden) renderGrid();
}
function step(d) {
  const i = index + d;
  if (i >= 0 && i < items.length) openViewer(i);
}
function fileNameFor(rec) {
  const d = new Date(rec.created);
  const p = (n) => String(n).padStart(2, "0");
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  const type = rec.blob.type || "";
  let ext = rec.type === "image" ? "jpg" : "mp4";
  if (type.includes("png")) ext = "png";
  else if (type.includes("heic") || type.includes("heif")) ext = "heic";
  else if (type.includes("quicktime")) ext = "mov";
  else if (type.includes("webm")) ext = "webm";
  return (rec.type === "image" ? "IMG_" : "VID_") + stamp + "." + ext;
}
async function removeRecord(rec) {
  await del(rec.id);
  onChange();
}
async function deleteCurrent() {
  const rec = items[index];
  if (!rec) return;
  if (!await ask("Delete this " + (rec.type === "video" ? "video" : "photo") + "? This cannot be undone.", "Delete", "Cancel", true)) return;
  try {
    await removeRecord(rec);
  } catch (e) {
    toast("Could not delete: " + errText(e));
    return;
  }
  closeViewer(true);
}
async function saveCurrent() {
  const rec = items[index];
  if (!rec) return;
  const name = fileNameFor(rec);
  const type = rec.blob.type || (rec.type === "image" ? "image/jpeg" : "video/mp4");
  let file;
  try {
    file = new File([rec.blob], name, { type, lastModified: rec.created });
  } catch (e) {
    toast("Could not prepare the file: " + errText(e));
    return;
  }
  let shared = false;
  if (navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      shared = true;
    } catch (e) {
      if (e && e.name === "AbortError") return;
      log("share failed", e);
    }
  }
  if (!shared) {
    try {
      const a = el("a", { href: blobUrl(rec.blob), download: name });
      document.body.append(a);
      a.click();
      a.remove();
      shared = true;
    } catch (e) {
      toast("Could not save: " + errText(e));
      return;
    }
  }
  if (await ask("Saved? Remove it from this temporary gallery now?", "Remove", "Keep")) {
    try {
      await removeRecord(rec);
      closeViewer(true);
    } catch (e) {
      toast("Could not remove: " + errText(e));
    }
  }
}
async function clearAll() {
  if (!items.length) return;
  if (!await ask("Delete all " + items.length + " captures? Anything not saved to Photos is gone for good.", "Delete all", "Cancel", true)) return;
  try {
    await clear();
  } catch (e) {
    toast("Could not clear: " + errText(e));
  }
  onChange();
  await renderGrid();
}

// src/settingsui.js
var app = null;
function initSettings(appRef) {
  app = appRef;
  $("setclose").addEventListener("click", closeSettings);
}
var settingsOpen = () => !$("settings").hidden;
function closeSettings() {
  $("settings").hidden = true;
  $("setbody").textContent = "";
}
function group(title, ...rows) {
  const g = el("div", { class: "group" }, rows.filter(Boolean));
  return [el("h3", { text: title }), g];
}
function infoRow(label, value) {
  return el("div", { class: "row" }, el("span", { class: "lbl", text: label }), el("span", { class: "sub", text: value }));
}
async function diagnostics() {
  const cam = app.camera;
  const v = cam.video;
  let settings = {};
  try {
    settings = cam.track ? cam.track.getSettings() : {};
  } catch {
  }
  const u = await usage();
  const st = status();
  const off = await app.offlineStatus();
  const lines = [
    "build: " + (document.body.dataset.build || "?"),
    "ua: " + navigator.userAgent,
    "standalone: " + isStandalone() + "  screen: " + innerWidth + "x" + innerHeight + " @" + devicePixelRatio,
    "mode: " + app.state.mode + "  facing: " + app.state.facing,
    "camera: " + (cam.label || "(none)") + (cam.front ? " [front]" : ""),
    "frame: " + v.videoWidth + "x" + v.videoHeight + "  settings: " + (settings.width || "?") + "x" + (settings.height || "?") + " @" + (settings.frameRate ? Math.round(settings.frameRate) : "?"),
    "requested: " + (cam.req ? cam.req.width + "x" + cam.req.height + " @" + cam.req.fps : "-"),
    "caps: w<=" + (cam.caps.width && cam.caps.width.max) + " h<=" + (cam.caps.height && cam.caps.height.max) + " fps<=" + (cam.caps.frameRate && Math.round(cam.caps.frameRate.max)),
    "zoom: " + (cam.caps.zoom ? cam.caps.zoom.min + "-" + cam.caps.zoom.max : "software") + " now " + Number(cam.zoom).toFixed(2),
    "torch: " + !!cam.caps.torch + "  wb: " + (cam.caps.whiteBalanceMode || []).join(","),
    "features: recorder=" + recorderAvailable() + " hevc=" + hevcRecordingSupported() + " webcodecs=" + webCodecsAvailable() + " imageCapture=" + systemStillSupported() + " wasm=" + segmentationSupported() + " share=" + (typeof navigator.share === "function") + " wakeLock=" + ("wakeLock" in navigator),
    "storage: " + (u.used != null ? fmtBytes(u.used) + " of " + fmtBytes(u.quota) : "n/a"),
    "offline: " + (off ? "rev=" + off.rev + " core=" + off.core + " extra=" + off.extra + "/" + off.extraTotal : "no service worker in control"),
    "gallery store: " + st.mode + (st.reason ? " (" + st.reason + ")" : "") + "  open=" + st.openMs + "ms  lastWrite=" + st.lastWriteMs + "ms  writing=" + st.pendingWrites + "  inMemory=" + st.inMemory,
    "--- timings (ms) ---",
    ...getPerf(),
    "--- log ---",
    ...getLog().slice(-40)
  ];
  return lines.join("\n");
}
async function openSettings() {
  const s = app.state;
  const cam = app.camera;
  const body = $("setbody");
  body.textContent = "";
  $("settings").hidden = false;
  body.append(el("p", { class: "version", text: "Camera " + (document.body.dataset.build || "") }));
  const devices = await cam.devices();
  const lens = el("select", { "aria-label": "Lens" });
  lens.append(el("option", { value: "", text: "Automatic" }));
  for (const d of devices) lens.append(el("option", { value: d.deviceId, text: d.label || "Camera" }));
  lens.value = devices.some((d) => d.deviceId === s.deviceId) ? s.deviceId : "";
  lens.addEventListener("change", () => app.set("deviceId", lens.value));
  const lensRow = el(
    "div",
    { class: "row" },
    el("span", { class: "lbl" }, "Lens", el("span", { class: "sub", text: "Automatic lets iOS switch lenses as you zoom (0.5\xD7, 1\xD7, telephoto)" })),
    lens
  );
  body.append(
    ...group(
      "Camera",
      lensRow,
      switchRow("Mirror front camera", "Save selfies the way the preview shows them", s.mirrorFront, (v) => app.set("mirrorFront", v)),
      switchRow("Grid", null, s.grid, (v) => app.set("grid", v)),
      Level.supported() ? switchRow("Level", "Needs motion-sensor access; iOS asks once per launch", s.level, (v) => app.setLevel(v)) : null,
      switchRow("Scan QR codes", "In Photo mode", s.qr, (v) => app.set("qr", v)),
      cam.canLockWb ? switchRow("Lock white balance", "Keeps colours from shifting between shots", s.wbLock, (v) => app.set("wbLock", v)) : null
    )
  );
  body.append(
    ...group(
      "Photo",
      segRow("JPEG quality", null, [[0.85, "Smaller"], [0.92, "High"], [0.98, "Max"]], s.jpegQ, (v) => app.set("jpegQ", v)),
      systemStillSupported() ? switchRow(
        "System photo pipeline",
        "Experimental. Uses the iOS still camera (real flash, less noise). Falls back to the live view if the result cannot be verified.",
        s.sysStill,
        (v) => app.set("sysStill", v)
      ) : null
    )
  );
  const resOptions = app.videoResOptions();
  const fpsOptions = app.videoFpsOptions();
  body.append(
    ...group(
      "Video",
      segRow("Resolution", null, resOptions.map((r) => [r, r === "2160" ? "4K" : r === "1080" ? "1080p" : "720p"]), s.videoRes, (v) => app.set("videoRes", v)),
      segRow("Frame rate", null, fpsOptions.map((f) => [f, String(f)]), s.videoFps, (v) => app.set("videoFps", v)),
      hevcRecordingSupported() ? segRow("Format", "High Efficiency files are about 40% smaller", [[false, "H.264"], [true, "HEVC"]], s.hevc, (v) => app.set("hevc", v)) : null,
      switchRow("Record sound", null, s.audio, (v) => app.set("audio", v))
    )
  );
  body.append(
    ...group(
      "Time-lapse and slo-mo",
      segRow("Time-lapse frame every", null, [[500, "0.5s"], [1e3, "1s"], [2e3, "2s"], [5e3, "5s"]], s.lapseInterval, (v) => app.set("lapseInterval", v)),
      segRow("Slo-mo speed", "Frames in between are blended: iOS does not give web pages 120/240 fps", [[2, "\xBD\xD7"], [4, "\xBC\xD7"]], s.slomo, (v) => app.set("slomo", v))
    )
  );
  const u = await usage();
  let n = 0;
  try {
    n = await count();
  } catch {
  }
  const off = await app.offlineStatus();
  let offText = "Not set up yet. Open the app once with a connection.";
  if (!("serviceWorker" in navigator)) offText = "Not available in this browser";
  else if (off && off.core) offText = off.extra >= off.extraTotal ? "Ready. The whole app is stored on this device." : "Ready, except Portrait and Cinematic (their engine is still downloading).";
  const wipe = el("button", { class: "pill danger small", text: "Delete all" });
  wipe.addEventListener("click", async () => {
    if (!await ask("Delete all captures in the temporary gallery?", "Delete all", "Cancel", true)) return;
    await clear().catch(() => {
    });
    app.refreshGalleryButton();
    toast("Gallery cleared");
    openSettings();
  });
  body.append(
    ...group(
      "Storage and privacy",
      infoRow("In temporary gallery", n + (n === 1 ? " item" : " items") + (u.used != null ? " \xB7 " + fmtBytes(u.used) + " used" : "")),
      status().mode === "memory" ? infoRow("Kept in", "Memory only: storage is not responding (" + status().reason + ")") : null,
      el("div", { class: "row" }, el("span", { class: "lbl" }, "Auto-delete", el("span", { class: "sub", text: "Unsaved captures are removed after 24 hours" })), wipe),
      infoRow("Works offline", offText),
      infoRow("Network", "Captures never leave this device. The only requests load this app\u2019s own files from this site.")
    )
  );
  const pre = el("pre", { class: "diag", text: await diagnostics() });
  const copy = el("button", { class: "pill small", text: "Copy" });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      toast("Diagnostics copied");
    } catch {
      toast("Select the text to copy it");
    }
  });
  body.append(
    ...group("Diagnostics", el("div", { class: "row" }, el("span", { class: "lbl", text: "Device and camera details" }), copy), pre)
  );
}

// src/main.js
var video = $("v");
var finder = $("finder");
var fx = $("fx");
var state2 = load();
var camera = new Camera(video, { onLost: () => onCameraLost(), onMute: () => reviveCamera(3e3), onUnmute: () => reviveTries = 0 });
var busy = false;
var session = null;
var counting = null;
var burstOn = false;
var fxRun = null;
var fxToken = 0;
var trayId = null;
var hudTimer = 0;
var wake = null;
var started = false;
var levelArmed = false;
var nativeOpen = false;
var reviveTimer = 0;
var reviveTries = 0;
var PHOTO_FAMILY = ["photo", "portrait", "night"];
var VIDEO_KIND = ["video", "cinematic", "slomo", "lapse"];
var RES = { 720: [1280, 720], 1080: [1920, 1080], 2160: [3840, 2160] };
var F_STOPS = ["16", "11", "8", "5.6", "4.5", "4", "2.8", "2.2", "1.8", "1.4"];
var ZOOM_PRESETS = [0.5, 1, 2, 3, 5];
var isVideoKind = (m = state2.mode) => VIDEO_KIND.includes(m);
var softZoom = () => camera.hwZoom ? 1 : camera.zoom;
function modeAvailable(m) {
  switch (m) {
    case "video":
      return recorderAvailable();
    case "cinematic":
      return recorderAvailable() && segmentationSupported() && typeof HTMLCanvasElement.prototype.captureStream === "function";
    case "portrait":
      return segmentationSupported();
    case "slomo":
    case "lapse":
      return webCodecsAvailable();
    default:
      return true;
  }
}
function streamSpec(mode = state2.mode) {
  switch (mode) {
    case "video": {
      const r = RES[state2.videoRes] || RES[1080];
      return { width: r[0], height: r[1], fps: state2.videoFps };
    }
    case "cinematic":
      return { width: 1280, height: 720, fps: 30 };
    case "slomo":
      return { width: 1280, height: 720, fps: 60 };
    case "lapse":
      return { width: 1920, height: 1080, fps: 30 };
    case "pano":
      return { width: 1920, height: 1440, fps: 30 };
    default:
      return { width: 4032, height: 3024, fps: 30 };
  }
}
function persist() {
  save(state2);
}
var opened = { facing: null, deviceId: null };
async function openCamera(force = false) {
  const spec = streamSpec();
  const same = !force && camera.live && camera.req && camera.req.width === spec.width && camera.req.height === spec.height && camera.req.fps === spec.fps && opened.facing === state2.facing && opened.deviceId === state2.deviceId;
  if (!same) {
    stopLoops();
    const t0 = performance.now();
    try {
      await camera.open({ facing: state2.facing, deviceId: state2.deviceId, ...spec, zoom: state2.zoom });
      perf("camera", { open: performance.now() - t0, asked: spec.width + "x" + spec.height + "@" + spec.fps, got: video.videoWidth + "x" + video.videoHeight });
    } catch (e) {
      if (e && e.message === "Superseded") return false;
      log("open failed", e);
      showStart(e);
      return false;
    }
    if (state2.deviceId && !camera.usedDevice) {
      state2.deviceId = "";
      toast("That lens is not available; using automatic");
    }
    if (camera.usedDevice) state2.facing = camera.front ? "user" : "environment";
    opened = { facing: state2.facing, deviceId: state2.deviceId };
    if (state2.wbLock && camera.canLockWb) camera.setWbLock(true);
  }
  hideStart();
  state2.zoom = camera.zoom;
  persist();
  afterCameraReady();
  requestWake();
  if (camera.track && camera.track.muted) reviveCamera(Math.min(3e4, 3e3 * 2 ** Math.min(reviveTries, 4)));
  return true;
}
function afterCameraReady() {
  const resOpts = videoResOptions();
  if (!resOpts.includes(state2.videoRes)) state2.videoRes = resOpts[resOpts.length - 1];
  if (!videoFpsOptions().includes(state2.videoFps)) state2.videoFps = 30;
  layout();
  applyPreview();
  renderTop();
  renderZoom();
  updateInfo();
  startLoops();
  if (isVideoKind() && state2.torch && camera.hasTorch) camera.setTorch(true);
}
async function onCameraLost() {
  if (counting) counting.cancel();
  burstOn = false;
  stopSession();
  if (document.hidden || nativeOpen) return;
  setTimeout(() => {
    if (!document.hidden && !nativeOpen && !camera.live && !camera.opening) openCamera(true);
  }, 400);
}
function reviveCamera(delay = 0) {
  clearTimeout(reviveTimer);
  reviveTimer = setTimeout(() => {
    if (document.hidden || !started || camera.opening || nativeOpen) return;
    if (!$("start").hidden) return;
    const t = camera.track;
    if (t && t.readyState === "live" && !t.muted) {
      reviveTries = 0;
      return;
    }
    if (busy || session || galleryOpen() || settingsOpen()) {
      reviveCamera(1500);
      return;
    }
    reviveTries++;
    log("reviving camera", { try: reviveTries, state: t ? t.readyState : "none", muted: !!(t && t.muted) });
    openCamera(true);
  }, delay);
}
function showStart(e) {
  const name = e && e.name;
  let msg;
  if (name === "NotAllowedError" || name === "SecurityError") {
    msg = 'Camera access is blocked. Allow the camera for this site (iOS Settings, or the "aA" menu in Safari), then tap the button.';
  } else if (name === "NotFoundError" || name === "OverconstrainedError") {
    msg = "No camera was found on this device.";
  } else if (name === "NotReadableError" || name === "AbortError") {
    msg = "The camera is busy in another app. Close it there and try again.";
  } else if (name === "NotSupportedError") {
    msg = errText(e);
  } else {
    msg = "Could not start the camera: " + errText(e);
  }
  $("startmsg").textContent = msg;
  $("start").hidden = false;
}
function hideStart() {
  $("start").hidden = true;
}
async function requestWake() {
  try {
    if ("wakeLock" in navigator && !document.hidden && (!wake || wake.released)) {
      wake = await navigator.wakeLock.request("screen");
    }
  } catch {
  }
}
function finderAspect() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const portrait = vw && vh ? vh >= vw : innerHeight >= innerWidth;
  if (PHOTO_FAMILY.includes(state2.mode) || state2.mode === "native") return aspectValue(state2.aspect, portrait);
  if (vw && vh) return vw / vh;
  return portrait ? 9 / 16 : 16 / 9;
}
function layout() {
  const r = $("view").getBoundingClientRect();
  if (!r.width || !r.height) return;
  const ar = finderAspect();
  let w = r.width;
  let h = w / ar;
  if (h > r.height) {
    h = r.height;
    w = h * ar;
  }
  finder.style.width = Math.floor(w) + "px";
  finder.style.height = Math.floor(h) + "px";
}
function applyPreview() {
  const z = PHOTO_FAMILY.includes(state2.mode) ? softZoom() : 1;
  const mirrorVideo = camera.front;
  video.style.transform = (mirrorVideo ? "scaleX(-1) " : "") + (z > 1.001 ? "scale(" + z.toFixed(3) + ")" : "");
  video.style.filter = state2.mode === "photo" ? cssFilter(state2.filter, state2.ev) : "none";
  const baked = state2.mode === "cinematic" && camera.front && state2.mirrorFront;
  fx.style.transform = camera.front && !baked ? "scaleX(-1)" : "";
  $("gridlines").hidden = !state2.grid;
  document.body.dataset.kind = isVideoKind() ? "video" : "photo";
  document.body.dataset.mode = state2.mode;
}
function updateInfo() {
  const info = $("info");
  if (session || !camera.live) {
    info.hidden = true;
    return;
  }
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  let text = "";
  if (state2.mode === "video" && vw) {
    let fps = state2.videoFps;
    try {
      const fr = camera.track.getSettings().frameRate;
      if (fr) fps = Math.round(fr);
    } catch {
    }
    const p = Math.min(vw, vh);
    text = (p >= 2160 ? "4K" : p + "p") + " \xB7 " + fps;
  } else if (state2.mode === "slomo") text = (state2.slomo === 4 ? "\xBC" : "\xBD") + "\xD7 speed";
  else if (state2.mode === "lapse") text = "Frame every " + state2.lapseInterval / 1e3 + "s";
  info.textContent = text;
  info.hidden = !text;
}
function showHint(text, ms = 0) {
  const h = $("hint");
  clearTimeout(showHint.t);
  if (!text) {
    h.hidden = true;
    return;
  }
  h.textContent = text;
  h.hidden = false;
  if (ms) showHint.t = setTimeout(() => h.hidden = true, ms);
}
var MODE_HINT = {
  night: "Hold still while it captures",
  pano: "Tap the shutter, then move slowly sideways",
  slomo: "Slow motion, no sound",
  native: "Opens the iOS camera for full-quality capture"
};
function ctl(id, label, iconName, opts = {}) {
  const b = el("button", { class: "ctl" + (opts.on ? " on" : "") + (trayId === id ? " open" : ""), "aria-label": opts.aria || label, data: { id } });
  if (iconName) b.append(icon(iconName));
  if (label) b.append(el("span", { text: label }));
  if (opts.disabled) b.disabled = true;
  b.addEventListener("click", () => {
    if (session && !opts.duringSession) return;
    opts.tap();
  });
  return b;
}
function cycle(key, values) {
  const i = values.indexOf(state2[key]);
  state2[key] = values[(i + 1) % values.length];
  persist();
}
function renderTop() {
  const top = $("top");
  top.textContent = "";
  const m = state2.mode;
  const items2 = [];
  if (m === "photo" || m === "portrait") {
    const can = camera.hasTorch || camera.front;
    items2.push(
      ctl("flash", state2.flash === "off" ? "Off" : state2.flash === "auto" ? "Auto" : "On", "flash", {
        on: state2.flash !== "off" && can,
        disabled: !can,
        aria: "Flash",
        tap: () => {
          cycle("flash", ["off", "auto", "on"]);
          renderTop();
        }
      })
    );
  }
  if (isVideoKind(m)) {
    items2.push(
      ctl("torch", state2.torch && camera.hasTorch ? "On" : "Off", "torch", {
        on: state2.torch && camera.hasTorch,
        disabled: !camera.hasTorch,
        aria: "Light",
        duringSession: true,
        tap: async () => {
          state2.torch = !state2.torch;
          await camera.setTorch(state2.torch);
          state2.torch = camera.torchOn;
          renderTop();
        }
      })
    );
  }
  if (PHOTO_FAMILY.includes(m)) {
    items2.push(
      ctl("timer", state2.timer ? state2.timer + "s" : "Off", "timer", {
        on: !!state2.timer,
        aria: "Self-timer",
        tap: () => {
          cycle("timer", [0, 3, 5, 10]);
          renderTop();
        }
      }),
      ctl("aspect", state2.aspect, "aspect", {
        aria: "Aspect ratio",
        tap: () => {
          cycle("aspect", ["4:3", "16:9", "1:1"]);
          layout();
          renderTop();
        }
      })
    );
  }
  if (m === "photo") {
    items2.push(
      ctl("filter", state2.filter === "none" ? "" : FILTERS[state2.filter].label, "filter", {
        on: state2.filter !== "none",
        aria: "Filter",
        tap: () => toggleTray("filter")
      }),
      ctl("ev", state2.ev === 0 ? "EV" : (state2.ev > 0 ? "+" : "") + state2.ev.toFixed(1), null, {
        on: state2.ev !== 0,
        aria: "Exposure",
        tap: () => toggleTray("ev")
      })
    );
  }
  if (m === "portrait" || m === "cinematic") {
    items2.push(
      ctl("depth", "\u0192/" + F_STOPS[state2.depth - 1], null, { aria: "Background blur", duringSession: true, tap: () => toggleTray("depth") })
    );
  }
  if (m === "video") {
    const res = videoResOptions();
    const fps = videoFpsOptions();
    items2.push(
      ctl("res", state2.videoRes === "2160" ? "4K" : state2.videoRes === "1080" ? "HD" : "720p", null, {
        aria: "Resolution",
        tap: () => {
          cycle("videoRes", res);
          renderTop();
          openCamera();
        }
      }),
      ctl("fps", String(state2.videoFps), null, {
        aria: "Frames per second",
        tap: () => {
          cycle("videoFps", fps);
          renderTop();
          openCamera();
        }
      })
    );
  }
  if (m === "slomo") {
    items2.push(
      ctl("speed", state2.slomo === 4 ? "\xBC\xD7" : "\xBD\xD7", null, {
        aria: "Slow-motion speed",
        tap: () => {
          cycle("slomo", [2, 4]);
          renderTop();
          updateInfo();
        }
      })
    );
  }
  if (m === "lapse") {
    items2.push(
      ctl("interval", state2.lapseInterval / 1e3 + "s", "timer", {
        aria: "Time-lapse interval",
        tap: () => {
          cycle("lapseInterval", [500, 1e3, 2e3, 5e3]);
          renderTop();
          updateInfo();
        }
      })
    );
  }
  if (m === "native") {
    items2.push(
      ctl("kind", state2.nativeKind === "video" ? "Video" : "Photo", null, {
        aria: "System camera capture type",
        tap: () => {
          cycle("nativeKind", ["photo", "video"]);
          renderTop();
        }
      })
    );
  }
  items2.push(
    ctl("settings", "", "settings", {
      aria: "Settings",
      tap: () => {
        if (busy || counting) return;
        closeTray();
        stopLoops();
        openSettings();
      }
    })
  );
  top.append(...items2);
}
function videoResOptions() {
  const c = camera.caps || {};
  const mw = Math.max(c.width && c.width.max || 0, c.height && c.height.max || 0);
  const mh = Math.min(c.width && c.width.max || 0, c.height && c.height.max || 0);
  const out = ["720"];
  if (!mw || mw >= 1920) out.push("1080");
  if (mw >= 3840 && mh >= 2160) out.push("2160");
  return out;
}
function videoFpsOptions() {
  const max = camera.caps && camera.caps.frameRate && camera.caps.frameRate.max || 30;
  const out = [24, 30];
  if (max >= 59) out.push(60);
  return out;
}
function closeTray() {
  trayId = null;
  $("tray").hidden = true;
  $("tray").textContent = "";
  document.querySelectorAll(".ctl.open").forEach((n) => n.classList.remove("open"));
}
function toggleTray(id) {
  if (trayId === id) {
    closeTray();
    return;
  }
  closeTray();
  trayId = id;
  const tray = $("tray");
  if (id === "filter") {
    const chips = el("div", { class: "chips" });
    for (const [key, f] of Object.entries(FILTERS)) {
      const c = el("button", { class: "chip" + (state2.filter === key ? " on" : ""), text: f.label });
      c.addEventListener("click", () => {
        state2.filter = key;
        persist();
        chips.querySelectorAll(".chip").forEach((n) => n.classList.toggle("on", n === c));
        applyPreview();
        renderTop();
      });
      chips.append(c);
    }
    tray.append(chips);
  } else if (id === "ev") {
    const label = el("span", { class: "traylabel" });
    const range = el("input", { type: "range", min: "-2", max: "2", step: "0.1", "aria-label": "Exposure" });
    range.value = String(state2.ev);
    const show = () => label.textContent = "Exposure " + (state2.ev > 0 ? "+" : "") + state2.ev.toFixed(1);
    range.addEventListener("input", () => {
      state2.ev = Math.round(Number(range.value) * 10) / 10;
      persist();
      show();
      applyPreview();
    });
    range.addEventListener("change", renderTopKeepTray);
    const reset = el("button", { class: "chip", text: "Reset" });
    reset.addEventListener("click", () => {
      state2.ev = 0;
      range.value = "0";
      persist();
      show();
      applyPreview();
      renderTopKeepTray();
    });
    show();
    tray.append(label, range, reset);
  } else if (id === "depth") {
    const label = el("span", { class: "traylabel" });
    const range = el("input", { type: "range", min: "1", max: "10", step: "1", "aria-label": "Background blur" });
    range.value = String(state2.depth);
    const show = () => label.textContent = "Background blur \u0192/" + F_STOPS[state2.depth - 1];
    range.addEventListener("input", () => {
      state2.depth = clamp(Math.round(Number(range.value)), 1, 10);
      persist();
      show();
    });
    range.addEventListener("change", renderTopKeepTray);
    show();
    tray.append(label, range);
  }
  tray.hidden = false;
  renderTopKeepTray();
}
function renderTopKeepTray() {
  renderTop();
}
function zoomUsable() {
  if (!camera.live) return false;
  if (session && session.kind === "pano") return false;
  return camera.hwZoom || PHOTO_FAMILY.includes(state2.mode);
}
function zoomLabel(z) {
  const v = Math.round(z * 10) / 10;
  return (v < 1 ? String(v).replace(/^0/, "") : String(v)) + "\xD7";
}
var zoomSliderOpen = false;
function renderZoom() {
  const box = $("zoom");
  box.textContent = "";
  if (!zoomUsable() || state2.mode === "native") return;
  const { min, max } = camera.zoomRange;
  const presets = ZOOM_PRESETS.filter((p) => p >= min - 0.01 && p <= max + 0.01);
  if (!presets.includes(1) && min <= 1 && max >= 1) presets.push(1);
  presets.sort((a, b) => a - b);
  let active = presets[0];
  for (const p of presets) if (camera.zoom >= p - 0.01) active = p;
  const chips = el("div", { class: "zoomchips", role: "group", "aria-label": "Zoom and lens" });
  for (const p of presets) {
    const on = p === active;
    const b = el("button", { class: "zchip" + (on ? " on" : ""), text: on ? zoomLabel(camera.zoom) : zoomLabel(p).replace("\xD7", ""), "aria-label": "Zoom " + p + "x" });
    b.addEventListener("click", () => {
      if (on && Math.abs(camera.zoom - p) < 0.02) {
        zoomSliderOpen = !zoomSliderOpen;
        renderZoom();
        return;
      }
      setZoom(p);
    });
    chips.append(b);
  }
  box.append(chips);
  if (zoomSliderOpen && max > min) {
    const range = el("input", { type: "range", min: "0", max: "1000", step: "1", "aria-label": "Zoom" });
    const toPos = (z) => Math.round(Math.log(z / min) / Math.log(max / min) * 1e3);
    const toZoom = (v) => min * Math.pow(max / min, v / 1e3);
    range.value = String(toPos(camera.zoom));
    range.addEventListener("input", () => setZoom(toZoom(Number(range.value)), true));
    range.addEventListener("change", () => renderZoom());
    box.append(range);
  }
}
function setZoom(z, fromSlider = false) {
  if (!zoomUsable()) return;
  state2.zoom = camera.setZoom(z);
  persist();
  applyPreview();
  if (fromSlider) {
    const on = document.querySelector(".zchip.on");
    if (on) on.textContent = zoomLabel(camera.zoom);
  } else renderZoom();
}
var pointers = /* @__PURE__ */ new Map();
var pinch = null;
function pinchDist() {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a.x - b.x, a.y - b.y);
}
finder.addEventListener("pointerdown", (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2 && zoomUsable()) pinch = { d: pinchDist(), z: camera.zoom };
});
finder.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size === 2) {
    const d = pinchDist();
    if (pinch.d > 8 && zoomUsable()) {
      state2.zoom = camera.setZoom(pinch.z * (d / pinch.d));
      applyPreview();
      const on = document.querySelector(".zchip.on");
      if (on) on.textContent = zoomLabel(camera.zoom);
    }
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2 && pinch) {
    pinch = null;
    persist();
    renderZoom();
  }
}
finder.addEventListener("pointerup", endPointer);
finder.addEventListener("pointercancel", endPointer);
finder.addEventListener("pointerleave", endPointer);
finder.addEventListener("click", (e) => {
  if (trayId && !$("tray").contains(e.target)) closeTray();
});
function renderModes() {
  const nav = $("modes");
  nav.textContent = "";
  for (const m of MODES) {
    if (!modeAvailable(m)) continue;
    const b = el("button", { class: "mode" + (m === state2.mode ? " on" : ""), data: { mode: m } }, icon(m), el("span", { text: MODE_LABEL[m] }));
    b.addEventListener("click", () => setMode(m));
    nav.append(b);
  }
  centerMode(false);
}
function centerMode(smooth = true) {
  const on = $("modes").querySelector(".mode.on");
  if (on && on.scrollIntoView) on.scrollIntoView({ inline: "center", block: "nearest", behavior: smooth ? "smooth" : "auto" });
}
async function setMode(m) {
  if (m === state2.mode || session || busy || counting) return;
  if (!modeAvailable(m)) return;
  closeTray();
  zoomSliderOpen = false;
  if (isVideoKind(state2.mode) && !isVideoKind(m) && camera.torchOn) camera.setTorch(false);
  state2.mode = m;
  persist();
  $("modes").querySelectorAll(".mode").forEach((n) => n.classList.toggle("on", n.dataset.mode === m));
  centerMode();
  stopLoops();
  applyPreview();
  renderTop();
  renderZoom();
  showHint(MODE_HINT[m] || "", 3500);
  await openCamera();
}
var qr = new QrScanner(video, onQr, { idle: () => !busy && !session && darkroom.pending === 0 });
var qrText = null;
function onQr(text) {
  qrText = text;
  const box = $("qr");
  if (!text || state2.mode !== "photo") {
    box.hidden = true;
    return;
  }
  const link = safeLink(text);
  $("qrtext").textContent = link ? link.hostname + (link.pathname.length > 1 ? link.pathname : "") : text.slice(0, 80);
  $("qropen").hidden = !link;
  box.hidden = false;
}
$("qropen").addEventListener("click", () => {
  const link = safeLink(qrText || "");
  if (!link) return;
  const a = el("a", { href: link.href, target: "_blank", rel: "noopener noreferrer" });
  document.body.append(a);
  a.click();
  a.remove();
});
$("qrcopy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(qrText || "");
    toast("Copied");
  } catch {
    toast("Could not copy");
  }
});
function startLoops() {
  if (galleryOpen() || settingsOpen()) return;
  if (state2.mode === "photo" && state2.qr && camera.live) qr.start();
  else qr.stop();
  if ((state2.mode === "portrait" || state2.mode === "cinematic") && camera.live) startFx();
  else stopFx();
}
function stopLoops() {
  qr.stop();
  stopFx();
}
function fxRate(costMs) {
  if (costMs > 60) return 10;
  if (costMs > 40) return 15;
  if (costMs > 26) return 20;
  return 30;
}
function stopFx() {
  fxToken++;
  if (fxRun) {
    fxRun.loop.stop();
    fxRun.blur.dispose();
    fxRun = null;
  }
  fx.hidden = true;
}
async function startFx() {
  if (fxRun) return;
  const token = ++fxToken;
  let seg;
  try {
    showHint("Loading the on-device portrait engine\u2026");
    seg = await loadSegmenter();
  } catch (e) {
    log("segmenter load failed", e);
    if (token === fxToken) showHint("Background blur could not load: " + errText(e), 5e3);
    return;
  }
  if (token !== fxToken) return;
  showHint(state2.mode === "cinematic" ? "Keeps the person sharp and blurs the background" : "Works on people: keep the subject within about 2 m", 3500);
  const blur = new LiveBlur(seg);
  const ctx = fx.getContext("2d");
  const run = { blur, loop: null, locked: false, cost: 0 };
  run.loop = new FrameLoop(
    video,
    () => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;
      const began = performance.now();
      let crop;
      let dims;
      if (state2.mode === "cinematic") {
        if (run.locked) {
          crop = cropRect(vw, vh, fx.width / fx.height, 1);
          dims = { w: fx.width, h: fx.height };
        } else {
          crop = { sx: 0, sy: 0, sw: vw, sh: vh };
          dims = fitDims(vw, vh, 1280);
        }
      } else {
        crop = cropRect(vw, vh, aspectValue(state2.aspect, vh > vw), softZoom());
        dims = fitDims(crop.sw, crop.sh, 960);
      }
      if (fx.width !== dims.w || fx.height !== dims.h) {
        fx.width = dims.w;
        fx.height = dims.h;
        blur.reset();
      }
      const bake = state2.mode === "cinematic" && camera.front && state2.mirrorFront;
      blur.render(ctx, fx.width, fx.height, video, crop, {
        mirror: bake,
        strength: state2.depth,
        segEvery: state2.mode === "cinematic" ? 2 : 1
      });
      if (blur.frame % 30 === 0 && blur.frame > 30) {
        if (!blur.active && !run.told) {
          run.told = true;
          showHint("No person in view, so nothing is blurred");
        } else if (blur.active && run.told) {
          run.told = false;
          showHint("");
        }
      }
      run.cost = run.cost ? run.cost * 0.9 + (performance.now() - began) * 0.1 : performance.now() - began;
      if (!run.locked && blur.frame % 20 === 0) run.loop.maxFps = fxRate(run.cost);
    },
    { maxFps: 30 }
  ).start();
  fxRun = run;
  fx.hidden = false;
}
var MAX_WAITING = 2;
var MIC_WAIT_MS = 15e3;
var ENCODER_WAIT_MS = 12e3;
var darkroom = {
  pending: 0,
  // jobs not finished yet
  waiting: 0,
  // full-size canvases held by photo jobs
  chain: Promise.resolve(),
  // photo jobs run one after another (encoding is processor work)
  waiters: [],
  /**
   * @param {string} what noun used in the error message ("photo", "video")
   * @param {() => Promise<void>} fn
   * @param {{photo?: boolean}} o photo jobs are serialised and count against MAX_WAITING; the others
   *        (finishing a recording is mostly waiting for the system) start right away
   */
  run(what, fn, o = {}) {
    this.pending++;
    if (o.photo) this.waiting++;
    showWorking();
    const work = async () => {
      try {
        await fn();
      } catch (e) {
        log("darkroom: " + what + " failed", e);
        toast("Could not save that " + what + ": " + errText(e), 4500);
        refreshGalleryButton();
      } finally {
        this.pending--;
        if (o.photo) this.waiting--;
        for (const w of this.waiters.splice(0)) w();
        showWorking();
      }
    };
    if (o.photo) {
      this.chain = this.chain.then(work);
      return this.chain;
    }
    return work();
  },
  /** Resolves when another full-size photo may be taken. */
  async room() {
    while (this.waiting >= MAX_WAITING) await new Promise((r) => this.waiters.push(r));
  },
  /** Resolves when nothing is being developed. */
  async idle() {
    while (this.pending > 0) await new Promise((r) => this.waiters.push(r));
  }
};
function showWorking() {
  $("gal").classList.toggle("working", darkroom.pending > 0);
  if (darkroom.pending === 0) galleryChanged();
}
var galleryUrl = null;
var galleryStamp = 0;
async function refreshGalleryButton() {
  const stamp = ++galleryStamp;
  try {
    const [n, last] = await Promise.all([count(), latest()]);
    if (stamp !== galleryStamp) return;
    $("galcount").textContent = n ? String(n) : "";
    const thumb = last && thumbOf(last);
    const old = galleryUrl;
    galleryUrl = thumb ? URL.createObjectURL(thumb) : null;
    $("gal").style.backgroundImage = galleryUrl ? 'url("' + galleryUrl + '")' : "";
    if (old) setTimeout(() => URL.revokeObjectURL(old), 1e3);
    if (darkroom.pending === 0) $("galprev").hidden = true;
  } catch (e) {
    log("gallery button", e);
  }
}
function showInstant(source, sw, sh) {
  if (!sw || !sh) return;
  try {
    const c = $("galprev");
    const side = Math.min(sw, sh);
    c.getContext("2d", { alpha: false }).drawImage(source, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, c.width, c.height);
    c.hidden = false;
  } catch (e) {
    log("instant preview", e);
  }
}
function onStoreChange() {
  refreshGalleryButton();
  galleryChanged();
}
function develop(canvas, mode, o = {}) {
  const created = o.created || Date.now();
  const quality = state2.jpegQ;
  const taken = performance.now();
  showInstant(canvas, canvas.width, canvas.height);
  darkroom.run(
    "photo",
    async () => {
      try {
        await frames(2);
        const t0 = performance.now();
        if (o.portrait) {
          const r = await portraitStill(canvas, o.portrait);
          log("portrait", { coverage: +r.coverage.toFixed(3), applied: r.applied });
          if (!r.applied) toast("No person found, so the photo was saved without blur", 3600);
        }
        if (o.matrix) await applyMatrix(canvas, o.matrix);
        const t1 = performance.now();
        const blob = await withTimeout(canvasToBlob(canvas, "image/jpeg", quality), 15e3, "Encoding the photo");
        const t2 = performance.now();
        const thumb = await makeThumb(canvas, canvas.width, canvas.height);
        add({ type: "image", blob, thumb, created, w: canvas.width, h: canvas.height, mode, size: blob.size });
        perf(mode, {
          size: (canvas.width * canvas.height / 1e6).toFixed(1) + "MP",
          queued: t0 - taken,
          effects: t1 - t0,
          encode: t2 - t1,
          thumb: performance.now() - t2,
          kb: Math.round(blob.size / 1024)
        });
      } finally {
        freeCanvas(canvas);
      }
    },
    { photo: true }
  );
}
function developVideo(mode, finish2, meta) {
  const t0 = performance.now();
  darkroom.run("video", async () => {
    const out = await withTimeout(finish2(), 2e4, "Finishing the recording");
    const blob = out && out.blob;
    if (!blob || blob.size < 800) throw new Error("the recording came out empty");
    add({
      type: "video",
      blob,
      thumb: meta.thumb || null,
      created: meta.created,
      w: out.w || meta.w || 0,
      h: out.h || meta.h || 0,
      duration: Math.round(out.duration ?? meta.duration ?? 0),
      mode,
      size: blob.size
    });
    perf(mode, { finish: performance.now() - t0, mb: (blob.size / 1048576).toFixed(1) });
  });
}
function blink() {
  const s = $("shade");
  s.classList.remove("blink");
  void s.offsetWidth;
  s.classList.add("blink");
}
function frameParams() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) throw new Error("The camera is not ready yet");
  return {
    vw,
    vh,
    ar: aspectValue(state2.aspect, vh > vw),
    zoom: softZoom(),
    mirror: camera.front && state2.mirrorFront
  };
}
async function flashOn(burst) {
  if (burst || state2.flash === "off") return null;
  if (state2.flash === "auto" && meanLuma(video) > 52) return null;
  if (camera.hasTorch) {
    await camera.setTorch(true);
    await sleep(480);
    return () => camera.setTorch(false);
  }
  if (camera.front) {
    $("screenflash").hidden = false;
    await sleep(280);
    return async () => {
      $("screenflash").hidden = true;
    };
  }
  return null;
}
async function grabStill(burst = false, readback = false) {
  const p = frameParams();
  const off = await flashOn(burst);
  let canvas;
  try {
    if (off) await nextFrame(video, 200);
    canvas = grab(video, p.vw, p.vh, { ar: p.ar, zoom: p.zoom, mirror: p.mirror, readback });
  } finally {
    if (off) await off();
  }
  blink();
  return canvas;
}
async function shootPhoto(burst = false) {
  const matrix = filterMatrix(state2.filter, state2.ev);
  const plain = isIdentity(matrix);
  const created = Date.now();
  const t0 = performance.now();
  if (!burst && state2.sysStill && systemStillSupported()) {
    const p = frameParams();
    const sys = await systemStill({ camera, video, flash: state2.flash });
    if (sys) {
      blink();
      try {
        const swap = sys.t.rot === 90 || sys.t.rot === 270;
        const ow = swap ? sys.h : sys.w;
        const oh = swap ? sys.w : sys.h;
        const untouched = sys.t.rot === 0 && !sys.t.flip && !p.mirror && p.zoom === 1 && plain && Math.abs(ow / oh - p.ar) < 0.012;
        if (untouched) {
          const thumb = await makeThumb(sys.img, sys.w, sys.h);
          add({ type: "image", blob: sys.blob, thumb, created, w: sys.w, h: sys.h, mode: "photo", size: sys.blob.size });
          return;
        }
        const oriented = orient(sys.img, sys.w, sys.h, sys.t);
        const canvas2 = grab(oriented, ow, oh, { ar: p.ar, zoom: p.zoom, mirror: p.mirror, readback: !plain });
        freeCanvas(oriented);
        develop(canvas2, "photo", { matrix: plain ? null : matrix, created });
        return;
      } finally {
        sys.release();
      }
    }
  }
  const canvas = await grabStill(burst, !plain);
  perf("shutter", { grab: performance.now() - t0 });
  develop(canvas, burst ? "burst" : "photo", { matrix: plain ? null : matrix, created });
}
async function shootPortrait() {
  const created = Date.now();
  const canvas = await grabStill(false);
  develop(canvas, "portrait", { portrait: state2.depth, created });
}
async function shootNight() {
  const p = frameParams();
  const t0 = performance.now();
  setBusy("Hold still\u2026");
  const { canvas, used } = await captureNight({
    video,
    camera,
    ar: p.ar,
    zoom: p.zoom,
    mirror: p.mirror,
    count: 10,
    restoreFps: streamSpec().fps,
    onProgress: (done, total) => $("busytext").textContent = "Hold still\u2026 " + done + "/" + total
  });
  blink();
  perf("night capture", { frames: used, ms: performance.now() - t0 });
  develop(canvas, "night", { created: Date.now() });
}
async function guarded(fn) {
  if (busy) return;
  busy = true;
  try {
    if (darkroom.waiting >= MAX_WAITING) {
      document.body.classList.add("busy");
      await darkroom.room();
    }
    await fn();
  } catch (e) {
    log("capture failed", e);
    toast(errText(e), 4e3);
  } finally {
    busy = false;
    setBusy(null);
    document.body.classList.remove("busy");
  }
}
async function runTimed(fn) {
  if (state2.timer > 0) {
    const ok = await countdown(state2.timer);
    if (!ok) return;
  }
  await guarded(fn);
}
function countdown(seconds) {
  return new Promise((resolve) => {
    const box = $("count");
    let left = seconds;
    box.textContent = String(left);
    box.hidden = false;
    const finish2 = (ok) => {
      clearInterval(counting.timer);
      counting = null;
      box.hidden = true;
      resolve(ok);
    };
    counting = {
      cancel: () => finish2(false),
      timer: setInterval(() => {
        left--;
        if (left <= 0) finish2(true);
        else box.textContent = String(left);
      }, 1e3)
    };
  });
}
async function startBurst() {
  if (busy || session || counting || state2.mode !== "photo" || !camera.live) return;
  burstOn = true;
  busy = true;
  let n = 0;
  const info = $("info");
  try {
    while (burstOn && n < 60) {
      await darkroom.room();
      if (!burstOn) break;
      await shootPhoto(true);
      n++;
      info.textContent = n + (n === 1 ? " shot" : " shots");
      info.hidden = false;
      await nextFrame(video, 120);
    }
  } catch (e) {
    log("burst", e);
    toast(errText(e));
  } finally {
    burstOn = false;
    busy = false;
    setTimeout(updateInfo, 900);
  }
}
function setRecordingUi(on) {
  document.body.classList.toggle("recording", on);
  $("hud").hidden = !on || session && session.kind === "pano";
  $("still").hidden = !(on && session && (session.kind === "video" || session.kind === "cinematic"));
  $("modes").inert = on;
  clearInterval(hudTimer);
  if (on) {
    const tick = () => {
      if (session && session.hud) $("hudtext").textContent = session.hud();
    };
    tick();
    hudTimer = setInterval(tick, 250);
  } else {
    $("hudtext").textContent = "";
  }
  renderZoom();
  updateInfo();
}
function stopSession() {
  if (!session) return;
  const s = session;
  session = null;
  setRecordingUi(false);
  try {
    s.stop();
  } catch (e) {
    log("session stop failed", e);
    toast(errText(e), 4e3);
  }
}
async function posterThumb() {
  try {
    return await withTimeout(makeThumb(video, video.videoWidth, video.videoHeight), 1500, "Thumbnail");
  } catch {
    return null;
  }
}
async function micTrack() {
  if (!state2.audio) return { stream: null, track: null };
  const pending2 = openMic();
  let stream;
  try {
    stream = await withTimeout(pending2, MIC_WAIT_MS, "Microphone");
  } catch (e) {
    log("mic", e);
    pending2.then(stopStream);
    toast("Recording without sound (the microphone did not answer)");
    return { stream: null, track: null };
  }
  if (!stream) {
    toast("Recording without sound (microphone not allowed)");
    return { stream: null, track: null };
  }
  return { stream, track: stream.getAudioTracks()[0] || null };
}
async function startVideo() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw) throw new Error("The camera is not ready yet");
  const created = Date.now();
  const tap = performance.now();
  const [thumb, mic] = await Promise.all([posterThumb(), micTrack()]);
  let fps = state2.videoFps;
  try {
    fps = Math.round(camera.track.getSettings().frameRate) || fps;
  } catch {
  }
  let useCanvas = camera.front && typeof HTMLCanvasElement.prototype.captureStream === "function";
  let feed = null;
  let rec = null;
  let w = vw;
  let h = vh;
  let me = null;
  const begin = () => {
    let videoTrack = camera.track;
    w = vw;
    h = vh;
    if (useCanvas) {
      const d = fitDims(vw, vh, 1920);
      const mirror = state2.mirrorFront;
      feed = new CanvasFeed({ video, width: d.w, height: d.h, fps: Math.min(30, fps), draw: (ctx, W, H) => drawCover(ctx, video, W, H, mirror) });
      videoTrack = feed.start();
      w = d.w;
      h = d.h;
    }
    const mime = pickMime({ hevc: state2.hevc, audio: !!mic.track });
    rec = new Recording({
      videoTrack,
      audioTrack: mic.track,
      mime,
      videoBits: videoBitrate(w, h, useCanvas ? Math.min(30, fps) : fps, state2.hevc && mime.includes("hvc1")),
      onStall: () => {
        if (!useCanvas || !me || session !== me) return;
        log("canvas recording stalled; falling back to the camera track");
        try {
          rec.rec && rec.rec.state !== "inactive" && rec.rec.stop();
        } catch {
        }
        feed.stop();
        feed = null;
        useCanvas = false;
        try {
          begin();
          t0 = performance.now();
          toast("Recording restarted: the first seconds were not captured", 4e3);
        } catch (e) {
          log("fallback recorder failed", e);
          toast(errText(e), 4e3);
          stopSession();
        }
      }
    }).start();
  };
  try {
    begin();
  } catch (e) {
    if (feed) feed.stop();
    stopStream(mic.stream);
    throw e;
  }
  let t0 = performance.now();
  perf("video start", { ms: t0 - tap, sound: mic.track ? "yes" : "no", source: useCanvas ? "canvas" : "camera" });
  me = session = {
    kind: "video",
    hud: () => fmtTime((performance.now() - t0) / 1e3),
    stop: () => {
      const duration = (performance.now() - t0) / 1e3;
      const usedFeed = feed;
      const size = { w, h };
      const file = rec.stop();
      showInstant(video, video.videoWidth, video.videoHeight);
      developVideo(
        "video",
        async () => {
          try {
            return { ...await file, duration, ...size };
          } finally {
            if (usedFeed) usedFeed.stop();
            stopStream(mic.stream);
          }
        },
        { thumb, created, duration, ...size }
      );
    }
  };
  setRecordingUi(true);
}
async function startCinematic() {
  if (!fxRun) throw new Error("Background blur is still loading");
  const created = Date.now();
  const [thumb, mic] = await Promise.all([posterThumb(), micTrack()]);
  if (!fxRun) {
    stopStream(mic.stream);
    throw new Error("Background blur is still loading");
  }
  fxRun.locked = true;
  const run = fxRun;
  const stream = fx.captureStream(30);
  const videoTrack = stream.getVideoTracks()[0];
  const mime = pickMime({ hevc: false, audio: !!mic.track });
  let rec;
  try {
    rec = new Recording({ videoTrack, audioTrack: mic.track, mime, videoBits: videoBitrate(fx.width, fx.height, 30) }).start();
  } catch (e) {
    run.locked = false;
    stopStream(stream);
    stopStream(mic.stream);
    throw e;
  }
  const t0 = performance.now();
  const w = fx.width;
  const h = fx.height;
  session = {
    kind: "cinematic",
    hud: () => fmtTime((performance.now() - t0) / 1e3),
    stop: () => {
      const duration = (performance.now() - t0) / 1e3;
      const file = rec.stop();
      run.locked = false;
      showInstant(fx, fx.width, fx.height);
      developVideo(
        "cinematic",
        async () => {
          try {
            return { ...await file, duration, w, h };
          } finally {
            stopStream(stream);
            stopStream(mic.stream);
          }
        },
        { thumb, created, duration, w, h }
      );
    }
  };
  setRecordingUi(true);
}
async function startSloMo() {
  const created = Date.now();
  const thumb = await posterThumb();
  const slo = new SloMo({
    video,
    factor: state2.slomo,
    mirror: camera.front && state2.mirrorFront,
    onLimit: () => {
      toast("Slo-mo clips are limited to 20 seconds");
      stopSession();
    }
  });
  try {
    await withTimeout(slo.start(), ENCODER_WAIT_MS, "Video encoder");
  } catch (e) {
    slo.abort();
    throw e;
  }
  session = {
    kind: "slomo",
    hud: () => fmtTime(slo.seconds) + " \u2192 " + fmtTime(slo.seconds * state2.slomo),
    stop: () => {
      showInstant(video, video.videoWidth, video.videoHeight);
      const file = slo.stop();
      developVideo(
        "slomo",
        async () => {
          const out = await file;
          log("slomo", { sourceFps: Math.round(out.sourceFps), blended: out.blended, frames: out.frames });
          return out;
        },
        { thumb, created }
      );
    }
  };
  setRecordingUi(true);
}
async function startLapse() {
  const created = Date.now();
  const thumb = await posterThumb();
  const lapse = new Lapse({
    video,
    interval: state2.lapseInterval,
    mirror: camera.front && state2.mirrorFront,
    onLimit: () => {
      toast("Time-lapse reached its 2-minute maximum");
      stopSession();
    }
  });
  try {
    await withTimeout(lapse.start(), ENCODER_WAIT_MS, "Video encoder");
  } catch (e) {
    lapse.abort();
    throw e;
  }
  session = {
    kind: "lapse",
    hud: () => fmtTime(lapse.seconds) + " \u2192 " + fmtTime(lapse.frames / 30),
    stop: () => {
      showInstant(video, video.videoWidth, video.videoHeight);
      const file = lapse.stop();
      developVideo("lapse", () => file, { thumb, created });
    }
  };
  setRecordingUi(true);
}
async function startPano() {
  const created = Date.now();
  const prev = $("panoprev");
  const pctx = prev.getContext("2d");
  pctx.clearRect(0, 0, prev.width, prev.height);
  if (camera.canLockWb) camera.setWbLock(true);
  const pano = new Pano(video, {
    onWarn: (m) => showHint(m, 2200),
    onAutoStop: (why) => {
      if (why === "full") toast("Panorama complete");
      stopSession();
    },
    onProgress: (p) => {
      const full = pano.canvas;
      if (!full) return;
      pctx.clearRect(0, 0, prev.width, prev.height);
      const scale = prev.height / pano.H;
      const wDraw = Math.min(prev.width, (p.x1 - p.x0) * scale);
      const dx = p.dir > 0 ? 0 : prev.width - wDraw;
      pctx.drawImage(full, p.x0, 0, p.x1 - p.x0, pano.H, dx, 0, wDraw, prev.height);
      $("panoline").style.transform = "translateY(" + clamp(p.drift * prev.height * 0.9, -30, 30).toFixed(1) + "px)";
    }
  });
  pano.start();
  $("panobar").hidden = false;
  showHint("Move slowly and steadily to one side. Tap the shutter to finish.", 4e3);
  session = {
    kind: "pano",
    stop: () => {
      const canvas = pano.stop();
      $("panobar").hidden = true;
      $("panoline").style.transform = "";
      if (camera.canLockWb && !state2.wbLock) camera.setWbLock(false);
      if (!canvas) {
        toast("Move the phone sideways while capturing to make a panorama", 3600);
        return;
      }
      develop(canvas, "pano", { created });
    }
  };
  setRecordingUi(true);
}
$("still").addEventListener("click", () => {
  if (!session || busy) return;
  if (darkroom.waiting >= MAX_WAITING) return;
  try {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let canvas;
    if (session.kind === "cinematic" && !fx.hidden) {
      canvas = makeCanvas(fx.width, fx.height);
      canvas.getContext("2d", { alpha: false }).drawImage(fx, 0, 0);
    } else {
      canvas = grab(video, vw, vh, { mirror: camera.front && state2.mirrorFront });
    }
    blink();
    develop(canvas, "photo");
  } catch (e) {
    toast(errText(e));
  }
});
function openNative() {
  const input = state2.nativeKind === "video" ? $("pickvideo") : $("pickphoto");
  input.setAttribute("capture", state2.facing === "user" ? "user" : "environment");
  input.value = "";
  nativeOpen = true;
  input.click();
}
function nativeClosed() {
  if (!nativeOpen) return;
  nativeOpen = false;
  reviveCamera(700);
}
function loadImage(url) {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  return img.decode().then(() => img);
}
function videoPoster(url) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    let done = false;
    const finish2 = async (ok) => {
      if (done) return;
      done = true;
      let thumb = null;
      const meta = { w: v.videoWidth || 0, h: v.videoHeight || 0, duration: Number.isFinite(v.duration) ? v.duration : 0 };
      if (ok && meta.w) {
        try {
          thumb = await makeThumb(v, meta.w, meta.h);
        } catch {
        }
      }
      v.removeAttribute("src");
      v.load();
      resolve({ thumb, ...meta });
    };
    v.addEventListener("loadeddata", () => {
      try {
        v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
      } catch {
        finish2(true);
      }
    });
    v.addEventListener("seeked", () => finish2(true));
    v.addEventListener("error", () => finish2(false));
    setTimeout(() => finish2(v.readyState >= 2), 6e3);
    v.src = url;
  });
}
function importNative(file) {
  if (!file) return;
  const isImage = /^image\//.test(file.type);
  const isVideo = /^video\//.test(file.type);
  if (!isImage && !isVideo) {
    toast("That file type is not supported");
    return;
  }
  const created = Date.now();
  darkroom.run(isImage ? "photo" : "video", async () => {
    const url = URL.createObjectURL(file);
    try {
      const blob = file.slice(0, file.size, file.type);
      if (isImage) {
        const img = await withTimeout(loadImage(url), 2e4, "Reading the photo");
        const thumb = await makeThumb(img, img.naturalWidth, img.naturalHeight);
        add({ type: "image", blob, thumb, created, w: img.naturalWidth, h: img.naturalHeight, mode: "native", size: blob.size });
      } else {
        const meta = await videoPoster(url);
        add({ type: "video", blob, thumb: meta.thumb, created, w: meta.w, h: meta.h, duration: Math.round(meta.duration), mode: "native", size: blob.size });
      }
      toast("Added to the gallery");
    } finally {
      URL.revokeObjectURL(url);
    }
  });
}
for (const id of ["pickphoto", "pickvideo"]) {
  const input = $(id);
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    input.value = "";
    importNative(file);
    nativeClosed();
  });
  input.addEventListener("cancel", nativeClosed);
}
document.addEventListener("pointerdown", nativeClosed, true);
async function onShutter() {
  if (counting) {
    counting.cancel();
    return;
  }
  if (session) {
    stopSession();
    return;
  }
  if (busy) return;
  if (state2.mode === "native") {
    openNative();
    return;
  }
  if (!camera.live) return;
  closeTray();
  switch (state2.mode) {
    case "photo":
      return runTimed(() => shootPhoto(false));
    case "portrait":
      return runTimed(shootPortrait);
    case "night":
      return runTimed(shootNight);
    default:
      break;
  }
  busy = true;
  document.body.classList.add("arming");
  try {
    if (state2.mode === "video") await startVideo();
    else if (state2.mode === "cinematic") await startCinematic();
    else if (state2.mode === "slomo") await startSloMo();
    else if (state2.mode === "lapse") await startLapse();
    else if (state2.mode === "pano") await startPano();
  } catch (e) {
    log("start failed", e);
    toast(errText(e), 4e3);
    session = null;
    setRecordingUi(false);
  } finally {
    busy = false;
    document.body.classList.remove("arming");
  }
}
var shutter = $("shutter");
var pressed = false;
var holdTimer = 0;
shutter.addEventListener("pointerdown", (e) => {
  if (e.button > 0) return;
  pressed = true;
  try {
    shutter.setPointerCapture(e.pointerId);
  } catch {
  }
  clearTimeout(holdTimer);
  if (state2.mode === "photo" && !busy && !session && !counting && !state2.timer) {
    holdTimer = setTimeout(() => {
      if (pressed) startBurst();
    }, 400);
  }
});
shutter.addEventListener("pointerup", () => {
  if (!pressed) return;
  pressed = false;
  clearTimeout(holdTimer);
  if (burstOn) {
    burstOn = false;
    return;
  }
  if (state2.mode === "native" && !session && !counting) return;
  onShutter();
});
shutter.addEventListener("pointercancel", () => {
  pressed = false;
  clearTimeout(holdTimer);
  burstOn = false;
});
shutter.addEventListener("click", (e) => {
  const nativeTap = state2.mode === "native" && !session && !counting;
  if (e.detail === 0 || nativeTap) onShutter();
});
$("flip").addEventListener("click", async () => {
  if (session || busy || counting) return;
  state2.facing = state2.facing === "environment" ? "user" : "environment";
  state2.deviceId = "";
  state2.zoom = 1;
  state2.torch = false;
  persist();
  closeTray();
  await openCamera(true);
});
$("gal").addEventListener("click", () => {
  if (session || busy) return;
  stopLoops();
  openGallery();
});
$("startbtn").addEventListener("click", () => openCamera(true));
var levelEl = $("level");
var level = new Level((roll) => {
  if (roll == null || !state2.level) {
    levelEl.hidden = true;
    return;
  }
  const rel = roll - 90 * Math.round(roll / 90);
  levelEl.hidden = false;
  levelEl.querySelector(".bar").style.transform = "rotate(" + (-rel).toFixed(1) + "deg)";
  levelEl.classList.toggle("flat", Math.abs(rel) < 1);
});
async function setLevel(on) {
  if (on) {
    const ok = await level.enable();
    if (!ok) {
      toast("Motion access was not allowed, so the level cannot be shown");
      return false;
    }
  } else level.disable();
  state2.level = on;
  persist();
  return true;
}
function set(key, value) {
  state2[key] = value;
  persist();
  switch (key) {
    case "deviceId":
      state2.zoom = 1;
      openCamera(true);
      break;
    case "videoRes":
    case "videoFps":
      if (state2.mode === "video") openCamera();
      renderTop();
      break;
    case "grid":
    case "mirrorFront":
      applyPreview();
      break;
    case "qr":
      startLoops();
      break;
    case "wbLock":
      camera.setWbLock(value);
      break;
    case "lapseInterval":
    case "slomo":
      renderTop();
      updateInfo();
      break;
    default:
      break;
  }
}
async function pauseApp() {
  if (counting) counting.cancel();
  burstOn = false;
  stopSession();
  stopLoops();
  await camera.stop();
}
var lifeChain = Promise.resolve();
function syncLifecycle() {
  lifeChain = lifeChain.then(async () => {
    if (document.hidden) await pauseApp();
    else {
      retry();
      checkForUpdate();
      if (started && !camera.live && !camera.opening) await openCamera(true);
    }
  }).catch((e) => log("lifecycle", e));
}
document.addEventListener("visibilitychange", syncLifecycle);
video.addEventListener("pause", () => {
  if (!document.hidden && camera.live && video.srcObject) video.play().catch(() => {
  });
});
window.addEventListener("pagehide", () => {
  if (camera.live) camera.stop();
});
var layoutRaf = 0;
function scheduleLayout() {
  cancelAnimationFrame(layoutRaf);
  layoutRaf = requestAnimationFrame(() => {
    layout();
    centerMode(false);
  });
}
window.addEventListener("resize", scheduleLayout);
window.addEventListener("orientationchange", () => setTimeout(scheduleLayout, 250));
video.addEventListener("resize", () => {
  layout();
  updateInfo();
});
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest || !e.target.closest(".viewstage, .diag")) e.preventDefault();
});
document.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false }
);
window.addEventListener("error", (e) => log("error", e.message || String(e.error)));
window.addEventListener("unhandledrejection", (e) => log("rejection", e.reason));
var app2 = {
  state: state2,
  camera,
  set,
  setLevel,
  videoResOptions,
  videoFpsOptions,
  refreshGalleryButton,
  offlineStatus: () => offlineStatus()
};
async function init2() {
  if (window.top !== window.self) {
    document.body.textContent = "This app cannot run inside another page.";
    return;
  }
  if (!modeAvailable(state2.mode)) state2.mode = "photo";
  initDialog();
  initGallery({ onChange: refreshGalleryButton, pending: () => darkroom.pending });
  initSettings(app2);
  $("flip").append(icon("flip"));
  renderModes();
  renderTop();
  applyPreview();
  layout();
  init({ onChange: onStoreChange, onNotice: (message) => toast(message, 7e3) });
  requestPersistence();
  refreshGalleryButton();
  if (state2.level && Level.supported()) {
    const arm = async () => {
      if (levelArmed) return;
      levelArmed = true;
      document.removeEventListener("click", arm, true);
      const ok = await level.enable();
      if (!ok) {
        state2.level = false;
        persist();
      }
    };
    document.addEventListener("click", arm, true);
  }
  started = true;
  await openCamera(true);
  showHint(MODE_HINT[state2.mode] || "", 3500);
  registerOffline().then(() => checkForUpdate());
}
$("galclose").addEventListener("click", () => {
  startLoops();
  reviveCamera(300);
});
$("setclose").addEventListener("click", () => {
  renderTop();
  renderZoom();
  updateInfo();
  startLoops();
  reviveCamera(300);
});
var swReg = null;
var updateChecked = 0;
var updateRev = null;
async function registerOffline() {
  if (!("serviceWorker" in navigator)) {
    log("offline: service workers are not available here");
    return;
  }
  try {
    swReg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    const first = !navigator.serviceWorker.controller;
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 4e3);
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
    }
    const st = await offlineStatus();
    log("offline", st);
    if (first && st && st.core) toast("Ready to work offline", 2600);
  } catch (e) {
    log("offline: not enabled", e);
  }
}
function offlineStatus() {
  const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!sw) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 1500);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data && typeof e.data === "object" ? e.data : null);
    };
    sw.postMessage({ type: "status" }, [channel.port2]);
  });
}
async function checkForUpdate(force = false) {
  const mine = document.body.dataset.rev;
  if (!mine || !force && Date.now() - updateChecked < 5 * 60 * 1e3) return;
  updateChecked = Date.now();
  try {
    const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store", credentials: "omit", redirect: "error" });
    if (!res.ok) return;
    const info = await res.json();
    const rev = info && info.rev;
    if (typeof rev !== "string" || !/^[0-9a-f]{8,40}$/.test(rev) || rev === mine) return;
    updateRev = rev;
    $("update").hidden = false;
    log("update available", rev);
    if (swReg) swReg.update().catch(() => {
    });
  } catch {
  }
}
function waitingWorker(reg, ms) {
  return new Promise((resolve) => {
    if (reg.waiting) return resolve(reg.waiting);
    let done = false;
    const finish2 = (w) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reg.removeEventListener("updatefound", watch);
      resolve(w);
    };
    const timer = setTimeout(() => finish2(reg.waiting || null), ms);
    const watch = () => {
      const w = reg.installing;
      if (!w) return finish2(reg.waiting || null);
      w.addEventListener("statechange", () => {
        if (w.state === "installed") finish2(reg.waiting || w);
        else if (w.state === "redundant") finish2(null);
      });
    };
    reg.addEventListener("updatefound", watch);
    if (reg.installing) watch();
  });
}
async function swapBuild() {
  const reg = swReg || navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
  if (!reg || !navigator.serviceWorker.controller) return false;
  try {
    await withTimeout(reg.update(), 8e3, "Update check");
  } catch (e) {
    log("update check", e);
  }
  const next = await waitingWorker(reg, 2e4);
  if (!next) return false;
  const swapped = new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
  next.postMessage({ type: "activate" });
  try {
    await withTimeout(swapped, 8e3, "Switching");
  } catch (e) {
    log("update switch", e);
    return false;
  }
  return true;
}
$("update").addEventListener("click", async () => {
  const btn = $("update");
  if (!updateRev || session || busy || btn.disabled) return;
  if (navigator.onLine === false) {
    toast("You are offline. The update installs when you are back online.", 3500);
    return;
  }
  if (darkroom.pending > 0) await darkroom.idle();
  const st = status();
  if (st.inMemory > 0 && st.mode === "memory") {
    if (!await ask("Captures that are only in memory will be lost on reload. Reload anyway?", "Reload", "Not now", true)) return;
  } else await withTimeout(settled(), 5e3, "Saving").catch(() => {
  });
  btn.disabled = true;
  btn.textContent = "Updating\u2026";
  if (await swapBuild()) {
    location.replace(location.pathname);
    return;
  }
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) await reg.unregister();
  } catch (e) {
    log("unregister", e);
  }
  location.replace(location.pathname + "?v=" + encodeURIComponent(updateRev));
});
window.__cam = {
  app: app2,
  state: state2,
  camera,
  store: store_exports,
  darkroom,
  get session() {
    return session;
  },
  get busy() {
    return busy;
  },
  get jobs() {
    return darkroom.pending;
  },
  checkForUpdate: () => checkForUpdate(true)
};
init2();
