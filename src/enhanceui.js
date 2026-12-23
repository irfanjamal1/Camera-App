// "Enhance" in the viewer, and the work behind it: one video at a time, while the app stays usable.
//
// The recording is untouched until the new file is complete, and is kept beside it afterwards: the viewer can show either
// one, and Save takes the one on show. What is still to be done is noted in local storage. If the page goes away (closed,
// updated, or ended by iOS), it starts again the next time.

import { $, el, sleep, log, perf, freeCanvas, withTimeout } from './util.js';
import { toast, ask } from './dom.js';
import { makeThumb } from './frame.js';
import { whenViewed, showAgain } from './gallery.js';
import * as store from './store.js';

const NOTE = 'cam.enhance'; // in local storage; also the name of the lock that tells other tabs that somebody is at it
const STARTS = 3; // a video that took the page down with it this often is left alone
const ASK_AGAIN = 40; // times, two seconds apart, when the disk is busy

/** Safari 16.4 and later. */
const supported = () =>
  typeof VideoDecoder === 'function' && typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' && typeof WebGL2RenderingContext === 'function';

let free = () => true;
const jobs = []; // { uid, share, starts, on: this start counts, paused, left: minutes, asked: by a tap, stop: AbortController }; the first one is being worked on
const mine = new Set(); // what this page has taken on; the rest of the note belongs to another tab, or waits for goOn()
let working = false;
let locked = false; // the lock is ours
let rec = null; // the capture in the viewer, as the store has it
let before = false; // the viewer shows it as it was recorded
let row = null;
let drawn = '';

/** A video is being worked on (not: waiting for the camera). The screen stays on for it: iOS would stop the work in the background. */
export const enhancing = () => working && free();

/** @param {{idle: () => boolean}} hooks  idle: nobody is taking a picture or recording */
export function initEnhance(hooks) {
  free = hooks.idle;
  if (!supported()) return;
  row = el('div', { class: 'enhance', hidden: true });
  $('viewsave').before(row);
  whenViewed(choose);
  // Being closed or left is not a crash.
  addEventListener('pagehide', () => note(true));
  document.addEventListener('visibilitychange', () => note());
  setTimeout(goOn, 4000); // the camera comes first
}

/** The viewer asks which version of a capture it should show. */
function choose(r) {
  r = (r && r.whole) || r;
  if (!r || !rec || r.uid !== rec.uid || !r.original) before = false;
  rec = r;
  draw();
  return before ? { ...r, blob: r.original, size: r.original.size, whole: r } : r;
}

function draw() {
  row.hidden = !rec || rec.type !== 'video';
  if (row.hidden) return;
  const job = jobs.find((j) => j.uid === rec.uid);
  const now = rec.original ? 'done' : job ? (job === jobs[0] ? 'busy' : 'waiting') : 'new'; // done: also while it is still being written
  if (now !== drawn) {
    drawn = now;
    const pill = (text, fn) => el('button', { class: 'pill', text, on: { click: fn } });
    const version = (text, original) => el('button', { text, on: { click: () => show(original) } });
    if (now === 'new') row.replaceChildren(pill('Enhance', add));
    else if (now === 'done') row.replaceChildren(el('div', { class: 'seg', role: 'group', 'aria-label': 'Compare' }, version('Original', true), version('Enhanced', false)), pill('Undo', undo));
    else row.replaceChildren(el('span', { class: 'share', role: 'progressbar', 'aria-label': 'Enhancing', 'aria-valuemin': 0, 'aria-valuemax': 100 }), pill('Cancel', () => cancel(rec.uid)));
  }
  if (job && now !== 'done') {
    const percent = Math.floor(job.share * 100);
    const text = now === 'waiting' ? 'Waiting' : job.paused ? 'Paused at ' + percent + '%' : 'Enhancing ' + percent + '%' + (job.left ? ' \u00b7 ' + job.left + ' min left' : '');
    row.firstChild.textContent = text;
    row.firstChild.setAttribute('aria-valuenow', percent);
    row.firstChild.setAttribute('aria-valuetext', text);
  }
  if (now === 'done') {
    [...row.firstChild.children].forEach((b, i) => {
      b.classList.toggle('on', before === !i);
      b.setAttribute('aria-pressed', String(before === !i));
    });
  }
}

function show(original) {
  if (before === original) return;
  before = original;
  showAgain();
}

async function undo() {
  const r = rec;
  if (!(await ask('Go back to the original? The enhanced version is deleted.', 'Go back', 'Cancel', true))) return;
  try {
    await patient(() => store.replace(r.uid, { blob: r.original, original: null }), 4);
    cancel(r.uid); // where the enhanced file is still being written, or the next start would make it again
  } catch (e) {
    log('enhance: undo', e);
    toast('That did not work just now. Try again in a moment.', 4000);
  }
}

// ---------------------------------------------------------------------------------------------
// The work

function add() {
  if (!rec || jobs.some((j) => j.uid === rec.uid)) return;
  start(rec.uid, 0, true);
}

function start(uid, starts, asked = false) {
  mine.add(uid);
  jobs.push({ uid, share: 0, starts, on: false, paused: false, left: 0, asked, stop: new AbortController() });
  note();
  draw();
  work();
}

function cancel(uid) {
  const i = jobs.findIndex((j) => j.uid === uid);
  if (i < 0) return;
  jobs[i].stop.abort();
  jobs.splice(i, 1);
  note();
  draw();
}

function noted() {
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem(NOTE));
  } catch {
    /* damaged: nothing to go on with */
  }
  return Array.isArray(list) ? list.slice(0, 20).filter((x) => x && typeof x.uid === 'string') : [];
}

/** @param {boolean} away the start under way does not count: a page that ends now was closed or left, and has not crashed */
function note(away = document.hidden) {
  const list = jobs.map((j) => ({ uid: j.uid, starts: j.starts - (away && j.on ? 1 : 0) })).concat(noted().filter((x) => !mine.has(x.uid)));
  try {
    if (list.length) localStorage.setItem(NOTE, JSON.stringify(list));
    else localStorage.removeItem(NOTE);
  } catch {
    /* then it does not start again by itself */
  }
}

/** What was left undone when the page went away. */
async function goOn() {
  const locks = navigator.locks && !locked && (await withTimeout(navigator.locks.query(), 2000, 'Locks').catch(() => null));
  if (locks && locks.held.some((l) => l.name === NOTE)) return; // another tab is at it
  for (const x of noted()) {
    if (mine.has(x.uid)) continue;
    if (x.starts < STARTS) start(x.uid, x.starts);
    else {
      mine.add(x.uid);
      log('enhance: given up after', x.starts, 'starts');
    }
  }
  note();
}

/** The camera comes first, and in the background iOS would take the codecs away in the middle of a picture. */
function resting(job) {
  const rest = !free() || document.hidden;
  if (rest !== job.paused) {
    job.paused = rest;
    draw();
  }
  return rest;
}

async function work() {
  if (working) return;
  working = true;
  let done;
  const over = new Promise((r) => (done = r));
  if (navigator.locks) navigator.locks.request(NOTE, { ifAvailable: true }, (lock) => (locked = !!lock && working) && over).catch(() => {});
  while (jobs.length) {
    const job = jobs[0];
    if (resting(job)) {
      // Getting ready takes a second encoder and a lot of memory: not beside a recording either.
      await sleep(250);
      continue;
    }
    job.starts++;
    job.on = true;
    note();
    try {
      await enhanceOne(job);
    } catch (e) {
      if (!job.stop.signal.aborted) {
        log('enhance', e);
        toast(e.code === 'refused' ? e.message : 'Enhancing did not work. The video is unchanged.', 5000);
      }
    }
    if (jobs[0] === job) jobs.shift();
    note();
    draw();
  }
  working = locked = false;
  done();
}

/** The capture; null: it is not there any more. Throws when that cannot be said just now. */
async function read(uid) {
  const r = await store.get(uid);
  const { mode, pendingWrites } = store.status();
  if (!r && (mode !== 'disk' || pendingWrites)) throw Object.assign(new Error('the video could not be read'), { code: 'unread' });
  return r;
}

/** Ask the store until the disk answers: while a long recording is being written, reads take too long. Counted, because time in the background is no time. */
async function patient(request, times = ASK_AGAIN, signal = null) {
  for (let i = 1; ; i++) {
    if (signal && signal.aborted) throw new DOMException('cancelled', 'AbortError');
    try {
      return await request();
    } catch (e) {
      if (e.code !== 'unread' || i >= times) throw e;
    }
    await sleep(2000);
  }
}

async function enhanceOne(job) {
  const { signal } = job.stop;
  const t0 = performance.now();
  let old = null;
  for (let i = 0; i < 2 && !old; i++) old = await patient(() => read(job.uid), ASK_AGAIN, signal); // missing once may be a read that failed
  if (!old || old.type !== 'video' || old.original) return;
  const { enhance } = await import('./enhance.js'); // large, and only needed here
  let missing = 0;
  let looked = 0;
  let count = 0; // pictures
  let begun = 0; // share that was done with the first one
  let last = 0; // time of the last one; 0 after a rest, which does not count
  let busy = 0; // ms
  const { blob, first, stats } = await enhance(old.blob, {
    signal,
    created: old.created,
    space: await space(),
    hold() {
      if (!resting(job)) return null;
      last = 0;
      return sleep(250);
    },
    onProgress(share) {
      const t = performance.now();
      if (last) busy += t - last;
      last = t;
      if (!count++) begun = share;
      if (count >= 60) job.left = Math.round(((1 - share) * busy) / (share - begun) / 60000);
      if (count === 60 && job.asked && job.left > 1) toast('This takes about ' + job.left + ' minutes. Keep the app open: it pauses when you leave.', 6000);
      const percent = Math.floor(share * 100);
      if (percent === Math.floor(job.share * 100) && count !== 60) return;
      job.share = share;
      draw();
      if (percent < looked + 5) return;
      looked = percent;
      // Deleted meanwhile? A read that failed says nothing, so it has to be missing twice.
      read(job.uid).then(
        (r) => {
          missing = r ? 0 : missing + 1;
          if (missing > 1) cancel(job.uid);
        },
        () => (missing = 0)
      );
    },
  });
  if (signal.aborted) return;
  const thumb = await makeThumb(first, first.width, first.height).catch((e) => (log('thumbnail', e), old.thumb));
  freeCanvas(first);
  old = await patient(() => store.replace(job.uid, { blob, thumb, original: old.blob }), ASK_AGAIN, signal);
  if (!old) return;
  await store.settled(); // until it is on the disk the note stays, so a page that ends now starts it again
  if (signal.aborted) return; // undone meanwhile
  perf('enhance', { total: performance.now() - t0, frames: stats.frames, fps: (stats.frames * 1000) / stats.total, crop: stats.crop.toFixed(3), errors: stats.decoderErrors + '/' + stats.encoderErrors + '/' + stats.graphicsErrors, rests: stats.rests });
  if (!rec || rec.uid !== job.uid) toast('Video enhanced');
}

async function space() {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return quota > 0 ? quota - usage : Infinity;
  } catch {
    return Infinity;
  }
}
