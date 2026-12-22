// Service worker: lets the app start and run with no connection.
// Generated into /sw.js by build.mjs (the lists below are filled in at build time). It only ever
// answers same-origin GET requests for this app's own files, and it never stores anything else.

const REV = "d47921fbb538";
const CACHE = 'camera-' + REV;
const CORE = ["assets/app-87c5ca61c9.css","assets/app-RHJJJK2L.js","assets/chunk-DNQ2KKUG.js","assets/chunk-G3ETU4A5.js","assets/chunk-M4RFY3QP.js","assets/chunk-MZH6IFAX.js","assets/chunk-RTNSQ3WH.js","index.html"]; // page, styles and scripts: everything needed to start
const EXTRA = {"model":"vendor/models/selfie_segmentation.tflite","simd":"vendor/tflite/tflite-simd.wasm","plain":"vendor/tflite/tflite.wasm"}; // large files used by Portrait and Cinematic

// Minimal WebAssembly module using a SIMD instruction: tells us which engine build this phone needs.
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

const SCOPE = self.registration.scope;
const at = (path) => new URL(path, SCOPE).href;

function extras() {
  let simd = false;
  try {
    simd = WebAssembly.validate(SIMD_PROBE);
  } catch {
    simd = false;
  }
  return [EXTRA.model, simd ? EXTRA.simd : EXTRA.plain];
}

const KNOWN = new Set([...CORE, EXTRA.model, EXTRA.simd, EXTRA.plain]);

/** Fetch one of our files fresh from the site and store it. */
async function store(cache, path) {
  const res = await fetch(new Request(at(path), { cache: 'reload', credentials: 'omit' }));
  if (!res.ok || res.type !== 'basic') throw new Error(path + ' -> ' + res.status);
  // A redirected response may not be used to answer a page load, so keep a clean copy.
  const clean = res.redirected ? new Response(await res.blob(), { status: 200, headers: res.headers }) : res;
  await cache.put(at(path), clean);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(CORE.map((p) => store(cache, p))); // all of it, or the install fails and is retried
      await Promise.allSettled(extras().map((p) => store(cache, p))); // best effort; fetched on demand otherwise
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('camera-') && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })()
  );
});

async function page() {
  const cache = await caches.open(CACHE);
  return (await cache.match(at('index.html'))) || fetch(at('index.html'), { credentials: 'omit' });
}

async function asset(path) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(at(path));
  if (hit) return hit;
  const res = await fetch(new Request(at(path), { credentials: 'omit' }));
  if (res.ok && res.type === 'basic' && !res.redirected) cache.put(at(path), res.clone()).catch(() => {});
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(SCOPE)) return;
  const path = url.pathname.slice(new URL(SCOPE).pathname.length);
  if (req.mode === 'navigate') {
    if (path === '' || path === 'index.html') event.respondWith(page());
    return;
  }
  if (KNOWN.has(path)) event.respondWith(asset(path));
  // Everything else (version.json above all) goes to the network untouched.
});

async function status() {
  const cache = await caches.open(CACHE);
  const have = new Set((await cache.keys()).map((r) => r.url));
  const need = extras();
  return {
    rev: REV,
    core: CORE.every((p) => have.has(at(p))),
    extra: need.filter((p) => have.has(at(p))).length,
    extraTotal: need.length,
  };
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data.type !== 'string') return;
  if (data.type === 'activate') self.skipWaiting();
  else if (data.type === 'status' && event.ports && event.ports[0]) {
    status().then(
      (s) => event.ports[0].postMessage(s),
      () => event.ports[0].postMessage(null)
    );
  }
});
