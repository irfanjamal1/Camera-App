// Service worker: lets the app start and run with no connection.
// Generated into /sw.js by build.mjs (the lists below are filled in at build time). It only ever
// answers same-origin GET requests for this app's own files, and it never stores anything else.

const REV = "ba5b3aab5793";
const CACHE = 'camera-' + REV;
const CORE = ["assets/app-4c1aca207e.css","assets/app-89c7a1e883.webmanifest","assets/app-NNBO5EZ5.js","assets/boot-9e2bd319e9.js","assets/chunk-2WMFSR3C.js","assets/chunk-3MVIJ3A7.js","assets/chunk-476ZUILE.js","assets/chunk-6TRM7N6P.js","assets/chunk-6ZGCT7MK.js","assets/chunk-AUGTNPSA.js","assets/chunk-CELPSWEC.js","assets/chunk-DYRCMFSY.js","assets/chunk-JUI67KSN.js","assets/chunk-NIC72ZSR.js","assets/chunk-UKQAVBBY.js","assets/chunk-WLBZTYO4.js","assets/chunk-YI7GBVEP.js","assets/icon-180-ad83f54242.png","assets/icon-192-35d060219d.png","assets/icon-512-b2d8eeb540.png","assets/live-worker-dd005a86.js","assets/photo-worker-e30c4eab.js","assets/qr-worker-492be40a.js","assets/subject-worker-ad913c7d.js","index.html"]; // page, styles and scripts: everything needed to start
const EXTRA = {"model":"vendor/models/selfie_segmentation.tflite","subject":"vendor/models/subject.bin","simd":"vendor/tflite/tflite-simd.wasm","plain":"vendor/tflite/tflite.wasm","sums":{"vendor/tflite/tflite-simd.wasm":"2f94d03bec242991db8e34be18802dcd136125f036370a76a050c940c4a07498","vendor/tflite/tflite.wasm":"23eb7aeab713db51e76559d8ed3dbbd3942d007bd1b06dcd7907b5cd68439b5e","vendor/models/selfie_segmentation.tflite":"8d13b7fae74af625c641226813616a2117bd6bca19eb3b75574621fc08557f27","vendor/models/subject.bin":"076ed6102fb3ffc995251a404730da501c684e8a328ef69b2f2d08483d5c0951"}}; // large files used by Portrait and Cinematic

// Minimal WebAssembly module using a SIMD instruction: tells us which engine build this phone needs.
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

// The page's security policy does not reach into its workers: a worker takes the policy its own file comes with,
// and a static host sends none. So it is added here; on other files it has no effect.
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";

const SCOPE = self.registration.scope;
const at = (path) => new URL(path, SCOPE).href;

function extras() {
  let simd = false;
  try {
    simd = WebAssembly.validate(SIMD_PROBE);
  } catch {
    simd = false;
  }
  return [EXTRA.model, EXTRA.subject, simd ? EXTRA.simd : EXTRA.plain];
}

const KNOWN = new Set([...CORE, EXTRA.model, EXTRA.subject, EXTRA.simd, EXTRA.plain]);

/** Scripts get the security policy. A redirected response may not answer a page load, so it is copied as well. */
async function clean(path, res) {
  const script = path.endsWith('.js');
  if (!script && !res.redirected) return res;
  const headers = { 'Content-Type': res.headers.get('Content-Type') || 'text/javascript' }; // the rest describes the transfer
  if (script) headers['Content-Security-Policy'] = POLICY;
  return new Response(await res.blob(), { status: 200, headers });
}

/**
 * Is this large file the one this build was made with? A copy can be damaged, and right after a release a server can
 * still hand out the file from before. The page refuses such a file, so it must not get into the cache: it would stay.
 */
async function genuine(path, res) {
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', await res.clone().arrayBuffer()));
  return Array.from(sum, (b) => b.toString(16).padStart(2, '0')).join('') === EXTRA.sums[path];
}

/** A large file from the copy that the build before this one left: an update is then a matter of kilobytes, not megabytes. */
async function kept(path) {
  const res = EXTRA.sums[path] && (await caches.match(at(path)));
  return res && (await genuine(path, res)) ? res : null;
}

/** Store one of our files, fetched fresh from the site unless the copy we have is as good. */
async function store(cache, path) {
  const same = await kept(path).catch(() => null);
  if (same) return cache.put(at(path), same);
  const res = await fetch(new Request(at(path), { cache: 'reload', credentials: 'omit' }));
  if (!res.ok || res.type !== 'basic') throw new Error(path + ' -> ' + res.status);
  if (EXTRA.sums[path] && !(await genuine(path, res))) throw new Error(path + ' belongs to another build');
  await cache.put(at(path), await clean(path, res));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(CORE.map((p) => store(cache, p))); // all of it, or the install fails and is retried
      // Right after a release a server can still hand out the previous page. It asks for scripts that are
      // not in this cache (nor on the site any more), so refuse it and try again later.
      const html = await (await cache.match(at('index.html'))).text();
      if (!html.includes('data-rev="' + REV + '"')) {
        await caches.delete(CACHE);
        throw new Error('the page belongs to another build');
      }
      await Promise.allSettled(extras().map((p) => store(cache, p))); // best effort; fetched on demand otherwise
      // A build that was waiting already may have taken charge meanwhile, and that deletes every other cache (see 'activate').
      if (!(await caches.has(CACHE))) throw new Error('the cache was deleted during the installation'); // the next check starts anew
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
  if (!res.ok || res.type !== 'basic' || res.redirected) return res;
  const ours = await clean(path, res);
  const copy = ours.clone(); // the page does not wait for the check: it makes its own
  (async () => (!EXTRA.sums[path] || (await genuine(path, copy))) && cache.put(at(path), copy))().catch(() => {});
  return ours;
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
