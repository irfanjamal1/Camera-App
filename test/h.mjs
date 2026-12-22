// Shared helpers for end-to-end tests.
import fs from 'node:fs';
import { startServer, stopServer, launch, BASE, MOCK, FIX, OUT, REPO } from './lib.mjs';
export { startServer, stopServer, launch, BASE, MOCK, FIX, OUT, REPO };

export const NOISE = /accounts\.google|favicon|Service Worker registration blocked by Playwright/;

export async function open(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 390, height: 844 },
    deviceScaleFactor: opts.dpr || 2,
    hasTouch: true,
    isMobile: !opts.desktop,
    serviceWorkers: opts.serviceWorkers || 'block', // offline support is tested on its own (t9)
  });
  await ctx.addInitScript({ path: MOCK });
  if (opts.init) await ctx.addInitScript(opts.init);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => {
    const t = m.text();
    if ((m.type() === 'error' || m.type() === 'warning') && !NOISE.test(t)) page.errors.push('[' + m.type() + '] ' + t);
    if (opts.verbose) console.log('   [' + m.type() + ']', t.slice(0, 240));
  });
  page.on('pageerror', (e) => page.errors.push('[pageerror] ' + e.message));
  if (process.env.DEBUG_REQ) page.on('requestfailed', (r) => console.log('   requestfailed', r.url().slice(0, 90), r.failure() && r.failure().errorText, r.resourceType()));
  await page.goto(BASE + '/app/index.html' + (opts.query || ''));
  if (opts.wait !== false) await ready(page);
  return page;
}

export async function ready(page) {
  await page.waitForFunction(() => window.__cam && window.__cam.camera.live && document.getElementById('v').videoWidth > 0, null, { timeout: 20000 });
  await page.waitForTimeout(350);
}

export const count = (page) => page.evaluate(() => window.__cam.store.count());

export async function waitCount(page, n, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const c = await count(page);
    if (c >= n) return c;
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + n + ' records (have ' + c + ')');
    await page.waitForTimeout(120);
  }
}

/** Nothing being captured, nothing being developed, nothing waiting to be written to disk. */
export async function waitIdle(page, ms = 30000) {
  await page.waitForFunction(() => !window.__cam.busy && !window.__cam.session && window.__cam.jobs === 0 && window.__cam.store.status().pendingWrites === 0, null, { timeout: ms });
}

export const records = (page) =>
  page.evaluate(async () => (await window.__cam.store.all()).map((r) => ({ id: r.id, type: r.type, mode: r.mode, w: r.w, h: r.h, size: r.blob.size, mime: r.blob.type, duration: r.duration, thumb: r.thumb ? r.thumb.size : 0 })));

export const clearStore = (page) => page.evaluate(() => window.__cam.store.clear());

/** Decode a stored image and sample colours at relative positions [[x,y], ...]. */
export function samples(page, id, points) {
  return page.evaluate(
    async ([id, points]) => {
      const rec = await window.__cam.store.get(id);
      const bmp = await createImageBitmap(rec.blob);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const px = points.map(([x, y]) => Array.from(ctx.getImageData(Math.round(x * (c.width - 1)), Math.round(y * (c.height - 1)), 1, 1).data.slice(0, 3)));
      return { w: bmp.width, h: bmp.height, px };
    },
    [id, points]
  );
}

/** Load a stored video in a <video>, report metadata and sample a frame. */
export function videoProbe(page, id, points = []) {
  return page.evaluate(
    async ([id, points]) => {
      const rec = await window.__cam.store.get(id);
      const url = URL.createObjectURL(rec.blob);
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.src = url;
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video error ' + (v.error && v.error.message))); setTimeout(() => rej(new Error('video load timeout')), 15000); });
      let duration = v.duration;
      if (!Number.isFinite(duration)) {
        // MediaRecorder output: seek far to make the browser compute the real duration
        v.currentTime = 1e6;
        await new Promise((res) => { v.onseeked = res; setTimeout(res, 3000); });
        duration = v.duration;
      }
      v.currentTime = Math.min(0.4, (Number.isFinite(duration) ? duration : 1) / 2);
      await new Promise((res) => { v.onseeked = res; setTimeout(res, 3000); });
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      for (let i = 0; i < 60; i++) { // "seeked" can come a moment before there is a picture to draw
        ctx.drawImage(v, 0, 0);
        if (ctx.getImageData(0, 0, 1, 1).data[3]) break;
        await new Promise((res) => setTimeout(res, 50));
      }
      const px = points.map(([x, y]) => Array.from(ctx.getImageData(Math.round(x * (c.width - 1)), Math.round(y * (c.height - 1)), 1, 1).data.slice(0, 3)));
      const hasAudio = !!(v.webkitAudioDecodedByteCount || (v.audioTracks && v.audioTracks.length) || v.mozHasAudio);
      const out = { w: v.videoWidth, h: v.videoHeight, duration, px, hasAudio, size: rec.blob.size, type: rec.blob.type };
      v.removeAttribute('src'); v.load(); // stop loading before the address is withdrawn
      URL.revokeObjectURL(url);
      return out;
    },
    [id, points]
  );
}

export const setMode = async (page, mode) => {
  await page.locator(`.mode[data-mode="${mode}"]`).tap();
  await page.waitForFunction((m) => window.__cam.state.mode === m && window.__cam.camera.live && !window.__cam.camera.opening, mode, { timeout: 20000 });
  await page.waitForTimeout(450);
};

export const shutter = (page) => page.locator('#shutter').tap();
export const ctl = (page, id) => page.locator(`.ctl[data-id="${id}"]`);

const isRed = ([r, g, b]) => r > 150 && g < 100 && b < 100;
const isGreen = ([r, g, b]) => g > 130 && r < 110 && b < 130;
const isWhite = ([r, g, b]) => r > 215 && g > 215 && b > 215;
export const color = { isRed, isGreen, isWhite };

// Positions of the mock scene's landmarks (relative), for a full uncropped frame.
export const MARK = { red: [0.17, 0.11], green: [0.8, 0.18], white: [0.3, 0.72] };

let failures = 0;
let passes = 0;
export function check(name, cond, detail = '') {
  if (cond) { passes++; console.log('  ok   ' + name); }
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}
export const summary = () => ({ passes, failures });

/** Save a stored blob to disk (for looking at it). */
export async function dump(page, id, file) {
  const fs = await import('node:fs');
  const b64 = await page.evaluate(async (id) => {
    const r = await window.__cam.store.get(id);
    const buf = new Uint8Array(await r.blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, id);
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
}

/** Sharpness (mean absolute Laplacian) and mean/std of luma in a relative rectangle of a stored image. */
/** How far two captures of the same scene are apart in one place (levels, on a quarter of the size: grain does not count). */
export function patchGap(page, a, b, rect) {
  return page.evaluate(
    async ([ids, rect]) => {
      const [p, q] = await Promise.all(ids.map(async (id) => {
        const bmp = await createImageBitmap((await window.__cam.store.get(id)).blob);
        const c = document.createElement('canvas');
        c.width = Math.round((rect[2] * bmp.width) / 4); c.height = Math.round((rect[3] * bmp.height) / 4);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, rect[0] * bmp.width, rect[1] * bmp.height, rect[2] * bmp.width, rect[3] * bmp.height, 0, 0, c.width, c.height);
        return ctx.getImageData(0, 0, c.width, c.height).data;
      }));
      let sum = 0;
      for (let i = 0; i < p.length; i += 4) sum += Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]);
      return sum / (p.length * 0.75);
    },
    [[a, b], rect]
  );
}

/** Puts a picture before the camera and waits until the viewfinder shows it. */
export function scene(page, name) {
  return page.evaluate(async (url) => {
    const { __mock: mock } = window;
    mock.image = url ? await mock.loadImage(url) : null;
    const v = document.getElementById('v');
    const from = mock.current.st.frame;
    while (mock.current.st.frame < from + 2) await new Promise((r) => setTimeout(r, 20));
    // Counting frames is not enough on a busy computer: compare what the viewfinder shows with what the camera draws.
    const look = (from) => {
      const x = Object.assign(document.createElement('canvas'), { width: 96, height: 128 }).getContext('2d', { willReadFrequently: true });
      x.drawImage(from, 0, 0, 96, 128);
      const d = x.getImageData(0, 0, 96, 128).data;
      const cells = new Array(48).fill(0); // means of 6 x 8 fields: a video and a canvas are not made smaller in the same way
      for (let i = 0; i < 96 * 128; i++) cells[Math.floor(i / 1536) * 6 + Math.floor((i % 96) / 16)] += (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 768;
      return cells;
    };
    for (let i = 0; ; i++) {
      const [a, b] = [look(v), look(mock.current.canvas)];
      const off = a.reduce((sum, x, k) => sum + Math.abs(x - b[k]), 0) / a.length;
      if (off < 5) return;
      if (i > 160) throw new Error('the viewfinder does not show ' + url + ' (off by ' + off.toFixed(1) + ')');
      await new Promise((r) => setTimeout(r, 50));
    }
  }, name && '/fx/' + name);
}

export function patchStats(page, id, rect) {
  return page.evaluate(
    async ([id, rect]) => {
      const rec = await window.__cam.store.get(id);
      const bmp = await createImageBitmap(rec.blob);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const x0 = Math.round(rect[0] * c.width), y0 = Math.round(rect[1] * c.height);
      const w = Math.round(rect[2] * c.width), h = Math.round(rect[3] * c.height);
      const d = ctx.getImageData(x0, y0, w, h).data;
      const g = new Float32Array(w * h);
      let sum = 0;
      for (let i = 0, j = 0; j < g.length; i += 4, j++) { g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; sum += g[j]; }
      const mean = sum / g.length;
      let v = 0, lap = 0, n = 0;
      for (let j = 0; j < g.length; j++) v += (g[j] - mean) ** 2;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const k = y * w + x; lap += Math.abs(4 * g[k] - g[k - 1] - g[k + 1] - g[k - w] - g[k + w]); n++; }
      // The same on a picture of a quarter of the size: how sharp the scene is, without the grain.
      const cw = Math.floor(w / 4), ch = Math.floor(h / 4), q = new Float32Array(cw * ch);
      for (let y = 0; y < ch * 4; y++) for (let x = 0; x < cw * 4; x++) q[(y >> 2) * cw + (x >> 2)] += g[y * w + x] / 16;
      let coarse = 0, m = 0;
      for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) { const k = y * cw + x; coarse += Math.abs(4 * q[k] - q[k - 1] - q[k + 1] - q[k - cw] - q[k + cw]); m++; }
      return { mean, std: Math.sqrt(v / g.length), sharp: lap / n, coarse: coarse / m, w: bmp.width, h: bmp.height };
    },
    [id, rect]
  );
}
