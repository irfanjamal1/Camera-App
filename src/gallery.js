// Temporary on-device gallery: grid, viewer, save to Photos (share sheet), delete.

import { $, el, fmtTime, fmtBytes, log, errText, sleep } from './util.js';
import { toast, ask, release, openers } from './dom.js';
import * as store from './store.js';
import { Stage, versionOf } from './viewstage.js';
import { MODE_LABEL } from './settings.js';

let items = [];
let index = -1;
let picked = null; // uids of the chosen captures while several are being chosen, else null
let onChange = () => {};
let pending = () => 0; // captures still being developed
let onView = (rec) => rec;
let stage = null; // the picture in the viewer and its gestures
const tiles = new Map(); // uid -> { node, version, url }
const spinners = []; // placeholders for captures that are still being developed

const NOTE_DISK = 'Kept only on this device, inside this app. Captures you have not saved to Photos are removed after 24 hours.';
const NOTE_MEMORY = 'Storage is not responding, so these are kept in memory and will be gone when the app closes. Save the ones you want to Photos now.';
const NOTE_PART = ' of these could not be stored and will be gone when the app closes. Save the ones you want to Photos now.';

export function initGallery(hooks) {
  onChange = hooks.onChange || onChange;
  pending = hooks.pending || pending;
  stage = new Stage($('viewstage'), { step, close: closeViewer, name: nameOf });
  document.addEventListener('keydown', onKey);
  // On the way down: main.js listens to the same button and wants to know then whether the gallery is still open.
  $('galclose').addEventListener('click', closeGallery, true);
  $('galselect').addEventListener('click', () => pick(new Set()));
  $('galcancel').addEventListener('click', () => pick(null));
  $('galall').addEventListener('click', () => pick(new Set(picked.size < items.length ? items.map((r) => r.uid) : [])));
  $('galsave').addEventListener('click', savePicked);
  $('galdel').addEventListener('click', deletePicked);
  $('galclear').addEventListener('click', clearAll);
  $('viewback').addEventListener('click', closeViewer);
  $('viewdel').addEventListener('click', deleteCurrent);
  $('viewsave').addEventListener('click', saveCurrent);
  $('viewprev').addEventListener('click', () => step(-1));
  $('viewnext').addEventListener('click', () => step(1));
}

let shown = { uid: '', at: 0 }; // the last one that was in the viewer
openers.viewer = () => {
  const tile = tiles.get(shown.uid) || [...tiles.values()][Math.min(shown.at, tiles.size - 1)]; // or the one in its place now
  return tile && tile.node;
};

/** fn(rec) is asked before the viewer shows a capture and returns what to show (another version of it, say). fn(null): it was closed. */
export function whenViewed(fn) {
  onView = fn;
}

/** Ask again: the capture on show has another version now. */
export function showAgain() {
  if (index >= 0) openViewer(index);
}

export const galleryOpen = () => !$('gallery').hidden || !$('viewer').hidden;

function badgeFor(rec) {
  if (rec.type === 'video') {
    const label = rec.mode && rec.mode !== 'video' ? (MODE_LABEL[rec.mode] || '').toLowerCase() + ' ' : '';
    return label + fmtTime(rec.duration || 0);
  }
  if (rec.mode && rec.mode !== 'photo' && MODE_LABEL[rec.mode]) return MODE_LABEL[rec.mode].toLowerCase();
  return '';
}

/** What a screen reader says: "Photo, 14:32", "Video, 12 seconds, 14:32", "Photo, night, 23:05". */
function nameOf(rec) {
  const parts = [rec.type === 'video' ? 'Video' : 'Photo'];
  if (MODE_LABEL[rec.mode] && !['photo', 'video', 'native'].includes(rec.mode)) parts.push(MODE_LABEL[rec.mode].toLowerCase());
  if (rec.type === 'video') {
    const sec = Math.max(1, Math.round(rec.duration || 0));
    const words = (n, unit) => (n ? [n + ' ' + unit + (n > 1 ? 's' : '')] : []);
    parts.push([...words(Math.floor(sec / 60), 'minute'), ...words(sec % 60, 'second')].join(' '));
  }
  parts.push(new Date(rec.created).toLocaleTimeString([], { timeStyle: 'short' }));
  return parts.join(', ');
}

function newTile(uid) {
  const node = el('button', { class: 'tile' });
  node.addEventListener('click', () => {
    if (!picked) return openViewer(items.findIndex((r) => r.uid === uid));
    if (!picked.delete(uid)) picked.add(uid);
    drawBars();
  });
  return { node, version: '', url: '' };
}

function fillTile(tile, rec) {
  const { node, url } = tile;
  const thumb = store.thumbOf(rec);
  const img = node.querySelector('img') || el('img', { alt: '', loading: 'lazy', decoding: 'async' });
  const badge = badgeFor(rec);
  tile.version = versionOf(rec);
  tile.url = thumb ? URL.createObjectURL(thumb) : '';
  if (thumb) img.src = tile.url;
  node.setAttribute('aria-label', nameOf(rec));
  node.replaceChildren(...(thumb ? [img] : []), ...(badge ? [el('span', { class: 'badge', text: badge })] : []));
  if (url) release(url);
}

/** Make these the children of the box. What is in its place already is not touched, so focus and scrolling survive. */
function arrange(box, nodes) {
  const wanted = new Set(nodes);
  for (const n of [...box.children]) if (!wanted.has(n)) n.remove();
  let at = box.firstChild;
  for (const n of nodes) {
    if (n === at) at = at.nextSibling;
    else box.insertBefore(n, at);
  }
}

/** Title, buttons and check marks: how many there are, or how many are chosen. */
function drawBars() {
  if (picked) for (const uid of picked) if (!tiles.has(uid)) picked.delete(uid);
  if (picked && !items.length) picked = null;
  const n = picked ? picked.size : 0;
  const many = n ? ' ' + n : '';
  $('galtitle').textContent = picked ? (n ? n + ' selected' : 'Select captures') : 'Gallery' + (items.length ? ' (' + items.length + ')' : '');
  $('galall').textContent = n && n === items.length ? 'None' : 'All';
  $('galdel').textContent = 'Delete' + many;
  $('galsave').textContent = 'Save' + many;
  $('galdel').disabled = $('galsave').disabled = !n;
  $('galselect').disabled = $('galclear').disabled = !items.length;
  const { mode, memOnly } = store.status();
  $('galnote').textContent = mode === 'memory' ? NOTE_MEMORY : memOnly ? memOnly + NOTE_PART : NOTE_DISK;
  for (const id of ['galclose', 'galselect', 'galfoot']) $(id).hidden = !!picked;
  for (const id of ['galcancel', 'galall', 'galpick']) $(id).hidden = !picked;
  for (const [uid, { node }] of tiles) {
    if (picked) node.setAttribute('aria-pressed', String(picked.has(uid)));
    else node.removeAttribute('aria-pressed');
  }
}

/** Choose several captures (a set of uids), or stop doing so (null). */
function pick(uids) {
  picked = uids;
  drawBars();
}

function drawGrid() {
  const nodes = [];
  // Captures that were taken but are not developed yet show as placeholders, then fill in.
  for (let i = 0; i < Math.min(pending(), 6); i++) {
    spinners[i] = spinners[i] || el('div', { class: 'tile developing', role: 'img', 'aria-label': 'Being processed' }, el('i', { class: 'spin small' }));
    nodes.push(spinners[i]);
  }
  const old = new Map(tiles);
  tiles.clear();
  for (const rec of items) {
    const tile = old.get(rec.uid) || newTile(rec.uid);
    old.delete(rec.uid);
    tiles.set(rec.uid, tile);
    if (tile.version !== versionOf(rec)) fillTile(tile, rec);
    nodes.push(tile.node);
  }
  if (!nodes.length) nodes.push(el('div', { class: 'empty', text: 'Nothing captured yet' }));
  const grid = $('galgrid');
  const at = [...grid.children].indexOf(document.activeElement);
  arrange(grid, nodes);
  for (const { url } of old.values()) if (url) release(url);
  drawBars();
  if (at >= 0 && !grid.contains(document.activeElement)) {
    // The tile with the focus is gone: on to the one that took its place.
    const next = nodes[Math.min(at, nodes.length - 1)];
    (next.tagName === 'BUTTON' ? next : $('gallery')).focus({ preventScroll: true });
  }
}

let renderSeq = 0;
/** Read the captures again and bring the grid, and the viewer when it is open, up to date. */
async function refresh() {
  const seq = ++renderSeq;
  let list;
  try {
    list = await store.all();
  } catch (e) {
    list = [];
    log('gallery', e);
  }
  if (seq !== renderSeq || $('gallery').hidden) return; // a newer one is on its way, or it was closed
  const on = items[index];
  items = list;
  drawGrid();
  if (!on) return;
  const i = items.findIndex((r) => r.uid === on.uid);
  if (i < 0) closeViewer();
  else openViewer(i); // it may have a new version, or new neighbours
}

export async function openGallery() {
  $('gallery').hidden = false;
  store.retry();
  await refresh();
  // Expired captures are cleared afterwards; if any go, the store reports a change and the grid redraws.
  store.sweep().catch((e) => log('sweep', e));
}

/** Something was added, developed, improved or removed: keep an open gallery up to date. */
export function galleryChanged() {
  if (!$('gallery').hidden) refresh();
}

export function closeGallery() {
  closeViewer();
  pick(null);
  $('gallery').hidden = true;
  $('galgrid').textContent = '';
  for (const { url } of tiles.values()) if (url) release(url);
  tiles.clear();
  items = [];
  store.retry(); // something may have been deleted: room for what had none
}

/** Show a capture. Also called for the one on show, to take over what changed. */
function openViewer(i) {
  if (i < 0 || i >= items.length) return;
  index = i;
  const rec = (items[i] = onView(items[i]));
  shown = { uid: rec.uid, at: i };
  $('viewer').hidden = false;
  stage.show(items, i);
  tiles.get(rec.uid).node.scrollIntoView({ block: 'nearest' }); // the gallery behind goes along

  const when = new Date(rec.created);
  const parts = [when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })];
  if (rec.w && rec.h) parts.push(rec.w + '\u00d7' + rec.h);
  parts.push(fmtBytes(rec.blob.size));
  $('viewinfo').textContent = parts.join(' \u00b7 ');
  $('viewprev').disabled = i === 0;
  $('viewnext').disabled = i === items.length - 1;
  $('viewsave').disabled = false;
}

function closeViewer() {
  if ($('viewer').hidden) return;
  $('viewer').hidden = true;
  stage.clear();
  onView(null);
  index = -1;
}

function step(d) {
  openViewer(index + d);
}

function onKey(e) {
  if ($('viewer').hidden || !$('dialog').hidden || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.target.tagName === 'VIDEO') return; // the player has its own keys
  if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'Delete' || e.key === 'Backspace') deleteCurrent();
  else return;
  e.preventDefault();
}

// ---------------------------------------------------------------------------------------------
// Save and delete

function fileNameFor(rec) {
  const d = new Date(rec.created);
  const p = (n) => String(n).padStart(2, '0');
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  const type = rec.blob.type || '';
  let ext = rec.type === 'image' ? 'jpg' : 'mp4';
  if (type.includes('png')) ext = 'png';
  else if (type.includes('heic') || type.includes('heif')) ext = 'heic';
  else if (type.includes('quicktime')) ext = 'mov';
  else if (type.includes('webm')) ext = 'webm';
  return (rec.type === 'image' ? 'IMG_' : 'VID_') + stamp + '.' + ext;
}

/** Files for the share sheet, no two with the same name: a burst takes several photos in one second. */
function filesOf(list) {
  const used = {};
  return list.map((rec) => {
    let name = fileNameFor(rec);
    const n = (used[name] = (used[name] || 0) + 1);
    if (n > 1) name = name.replace('.', '_' + n + '.');
    const type = rec.blob.type || (rec.type === 'image' ? 'image/jpeg' : 'video/mp4');
    return { rec, file: new File([rec.blob], name, { type, lastModified: rec.created }) };
  });
}

// iOS 16.2 to 16.7 leave "Save Image" out of the share sheet (WebKit bug 255641; films are not affected). Touching and
// holding a photo in the viewer still offers it.
const NO_SAVE_IMAGE = / OS 16_[2-7]\D/.test(navigator.userAgent);
const holdIt = () => ($('viewer').hidden ? 'Open a photo, touch and hold it' : 'Touch and hold the photo') + ', then tap Save to Photos';

// WebKit reads all files of one share before the sheet opens, and has them in memory twice.
const MOST_BYTES = 200 * 1048576;

const canShare = (files) => !!(navigator.share && navigator.canShare && navigator.canShare({ files }));

/** The first files of a list: `most` at the most, and no more bytes than one share can take. */
function portion(list, most) {
  let n = 0;
  let bytes = 0;
  while (n < Math.min(list.length, most) && (!n || bytes + list[n].file.size <= MOST_BYTES)) bytes += list[n++].file.size;
  return list.slice(0, n);
}

let quietUntil = 0;
/**
 * Hand captures to the share sheet (Save to Photos, Files, AirDrop), all of them at once. Runs right inside a tap:
 * nothing may be waited for before the first navigator.share. Returns the captures that went through.
 */
async function save(list) {
  if (performance.now() < quietUntil) return []; // a double tap: the sheet is on its way, and a second call would be refused
  if (NO_SAVE_IMAGE && list.some((r) => r.type === 'image')) {
    toast((list.length > 1 ? 'This version of iOS saves photos one at a time. ' : '') + holdIt(), 7000);
    list = list.filter((r) => r.type !== 'image');
    if (!list.length) return [];
  }
  const all = filesOf(list);
  const done = [];
  const shareable = all.filter((x) => canShare([x.file]));
  let left = shareable;
  let most = left.length; // files in one share, fewer once the system has refused some
  let why = '';
  while (left.length) {
    const part = portion(left, most);
    const n = part.length;
    if (!why && n < left.length) why = left.length + ' captures are too much for one go.';
    if (why) {
      // Every share needs a tap of its own, and who taps should know why there is more than one.
      const which = (done.length ? 'next' : 'first') + (n > 1 ? ' ' + n : ' one');
      if (!(await ask(why + ' Save the ' + which + ' now?', n > 1 ? 'Save ' + n : 'Save', done.length ? 'Stop' : 'Cancel'))) return done;
    }
    const answer = await share(part.map((x) => x.file));
    if (answer === 'closed') return done;
    if (answer === 'refused' && n > 1) {
      most = Math.ceil(n / 2);
      why = 'The system did not take ' + n + ' at once.';
      continue;
    }
    if (answer === 'refused' && !download(part[0].file)) return done;
    done.push(...part.map((x) => x.rec));
    left = left.slice(n);
    why = done.length + ' of ' + shareable.length + ' are done.';
  }
  // Browsers without a share sheet for files: the ordinary download.
  for (const x of all) {
    if (shareable.includes(x)) continue;
    if (done.length) await sleep(400); // several in one moment are not all accepted
    if (!download(x.file)) break;
    done.push(x.rec);
  }
  return done;
}

/** One share: 'done', 'closed' (by the person, or it cannot be done now) or 'refused' (too much at once, a file that cannot be read …). */
async function share(files) {
  const bytes = files.reduce((n, f) => n + f.size, 0);
  quietUntil = performance.now() + 2500 + bytes / 5e4;
  if (bytes > 40e6 && files.length > 1) toast('Preparing ' + files.length + ' files\u2026');
  try {
    if (!canShare(files)) return 'refused';
    await navigator.share({ files }); // files only: with a text beside them iOS leaves "Save Image" out
    return 'done';
  } catch (e) {
    if (e.name === 'AbortError' && !/reading/i.test(e.message)) return 'closed'; // WebKit uses the same name for files it cannot read
    log('share', e);
    if (e.name !== 'InvalidStateError') return 'refused';
    // The share before this one never ended (WebKit bug 231995 on iOS 16.0 and 16.1): there is no way to share again.
    toast(files.every((f) => f.type.startsWith('image/')) ? holdIt() : 'The share sheet does not open again. Close the app, open it and save then.', 7000);
    return 'closed';
  } finally {
    quietUntil = 0;
  }
}

/** Fallback: hand the file to the browser's downloader. */
function download(file) {
  try {
    const a = el('a', { href: URL.createObjectURL(file), download: file.name });
    document.body.append(a);
    a.click();
    a.remove();
    release(a.href, 60000); // it is read while it is being saved
    return true;
  } catch (e) {
    toast('Could not save: ' + errText(e));
    return false;
  }
}

/** Delete captures. False when that did not work. */
async function remove(list) {
  try {
    await store.del(list.map((r) => r.uid));
    onChange();
    return true;
  } catch (e) {
    toast('Could not delete: ' + errText(e));
    return false;
  }
}

/** An enhanced video is two files, and only one of them was handed over. Whoever removes it has to know that both go. */
function removeSaved(list) {
  const n = list.length;
  const two = list.filter((r) => r.original).length;
  let more = '';
  if (two && n === 1) more = ' The ' + (list[0].whole ? 'enhanced version' : 'original recording') + ' was not in this save and is deleted too.';
  else if (two) more = ' ' + (two > 1 ? two + ' of them also have' : 'One of them also has') + ' an original recording, which was not in this save and is deleted too.';
  return ask('Saved? Remove ' + (n > 1 ? 'these ' + n : 'it') + ' from this temporary gallery now?' + more, 'Remove', 'Keep', two > 0).then((yes) => yes && remove(list));
}
const askToDelete = (what, button) => ask('Delete ' + what + '? This cannot be undone.', button, 'Cancel', true);
const kind = (rec) => (rec.type === 'video' ? 'this video' : 'this photo');
/** Back to the gallery, unless the viewer shows another one by now. */
const leave = (rec) => items[index] && items[index].uid === rec.uid && closeViewer();

async function deleteCurrent() {
  const rec = items[index];
  if (rec && (await askToDelete(kind(rec), 'Delete')) && (await remove([rec]))) leave(rec);
}

async function saveCurrent() {
  const rec = items[index];
  if (!rec) return;
  const saved = await save([rec]);
  if (saved.length && (await removeSaved(saved))) leave(rec);
}

// Whole: the list may still hold the version that was last looked at, see openViewer().
const pickedOnes = () => items.filter((r) => picked && picked.has(r.uid)).map((r) => r.whole || r);

async function deletePicked() {
  const list = pickedOnes();
  if (!list.length) return;
  const n = list.length;
  if ((await (n > 1 ? askToDelete('these ' + n + ' captures', 'Delete ' + n) : askToDelete(kind(list[0]), 'Delete'))) && (await remove(list))) pick(null);
}

async function savePicked() {
  const saved = await save(pickedOnes().reverse()); // the oldest first: Photos lists them in the order they arrive
  if (!saved.length) return;
  pick(null);
  await removeSaved(saved);
}

async function clearAll() {
  if (!items.length) return;
  if (!(await ask('Delete all ' + items.length + ' captures? Anything not saved to Photos is gone for good.', 'Delete all', 'Cancel', true))) return;
  try {
    await store.clear();
  } catch (e) {
    toast('Could not clear: ' + errText(e));
  }
  onChange();
  await refresh();
}
