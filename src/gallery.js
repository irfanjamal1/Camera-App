// Temporary on-device gallery: grid, viewer, save to Photos (share sheet), delete.

import { $, el, fmtTime, fmtBytes, log, errText } from './util.js';
import { toast, ask } from './dom.js';
import * as store from './store.js';
import { MODE_LABEL } from './settings.js';

const urls = new Set();
function blobUrl(blob) {
  const u = URL.createObjectURL(blob);
  urls.add(u);
  return u;
}
function freeUrls() {
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls.clear();
}

let items = [];
let index = -1;
let onChange = () => {};
let pending = () => 0; // captures still being developed
let stageUrl = null;
let stale = false;

const NOTE_DISK = 'Kept only on this device, inside this app. Captures you have not saved to Photos are removed after 24 hours.';
const NOTE_MEMORY = 'Storage is not responding, so these are kept in memory and will be gone when the app closes. Save the ones you want to Photos now.';

export function initGallery(hooks) {
  onChange = hooks.onChange || onChange;
  pending = hooks.pending || pending;
  $('galclose').addEventListener('click', closeGallery);
  $('galclear').addEventListener('click', clearAll);
  $('viewback').addEventListener('click', () => closeViewer(true));
  $('viewdel').addEventListener('click', deleteCurrent);
  $('viewsave').addEventListener('click', saveCurrent);
  $('viewprev').addEventListener('click', () => step(-1));
  $('viewnext').addEventListener('click', () => step(1));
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

let renderSeq = 0;
async function renderGrid() {
  const seq = ++renderSeq;
  stale = false;
  let list;
  try {
    list = await store.all();
  } catch (e) {
    list = [];
    log('gallery', e);
  }
  if (seq !== renderSeq || $('gallery').hidden) return; // a newer render is on its way, or it was closed
  items = list;
  freeUrls();
  const grid = $('galgrid');
  grid.textContent = '';
  const developing = pending();
  $('galtitle').textContent = items.length ? 'Gallery (' + items.length + ')' : 'Gallery';
  $('galclear').disabled = !items.length;
  $('galnote').textContent = store.status().mode === 'memory' ? NOTE_MEMORY : NOTE_DISK;
  if (!items.length && !developing) {
    grid.append(el('div', { class: 'empty', text: 'Nothing captured yet' }));
    return;
  }
  const frag = document.createDocumentFragment();
  // Captures that were taken but are not developed yet show as placeholders, then fill in.
  for (let i = 0; i < Math.min(developing, 6); i++) {
    frag.append(el('div', { class: 'tile developing', 'aria-label': 'Being processed' }, el('i', { class: 'spin small' })));
  }
  items.forEach((rec, i) => {
    const tile = el('button', { class: 'tile', 'aria-label': (rec.type === 'video' ? 'Video ' : 'Photo ') + (i + 1) });
    const thumb = store.thumbOf(rec);
    if (thumb) {
      const img = el('img', { alt: '', loading: 'lazy', decoding: 'async' });
      img.src = blobUrl(thumb);
      tile.append(img);
    }
    const badge = badgeFor(rec);
    if (badge) tile.append(el('span', { class: 'badge', text: badge }));
    tile.addEventListener('click', () => openViewer(i));
    frag.append(tile);
  });
  grid.append(frag);
}

export async function openGallery() {
  $('gallery').hidden = false;
  store.retry();
  await renderGrid();
  // Expired captures are cleared afterwards; if any go, the store reports a change and the grid redraws.
  store.sweep().catch((e) => log('sweep', e));
}

/** Something was added, developed or removed: keep an open gallery up to date. */
export function galleryChanged() {
  if ($('gallery').hidden) return;
  if (!$('viewer').hidden) {
    stale = true; // refreshed when the viewer closes
    return;
  }
  renderGrid();
}

export function closeGallery() {
  closeViewer(false);
  $('gallery').hidden = true;
  $('galgrid').textContent = '';
  freeUrls();
  items = [];
}

function clearStage() {
  const stage = $('viewstage');
  const v = stage.querySelector('video');
  if (v) {
    try {
      v.pause();
      v.removeAttribute('src');
      v.load();
    } catch {
      /* ignore */
    }
  }
  stage.textContent = '';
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
  const stage = $('viewstage');
  if (rec.type === 'image') {
    stage.append(el('img', { src: stageUrl, alt: 'Captured photo' }));
  } else {
    const v = el('video', { controls: true, playsInline: true, loop: true });
    v.setAttribute('playsinline', '');
    v.src = stageUrl;
    stage.append(v);
    v.play().catch(() => {});
  }
  const when = new Date(rec.created);
  const parts = [when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })];
  if (rec.w && rec.h) parts.push(rec.w + '\u00d7' + rec.h);
  parts.push(fmtBytes(rec.blob.size));
  $('viewinfo').textContent = parts.join(' \u00b7 ');
  $('viewprev').disabled = i === 0;
  $('viewnext').disabled = i === items.length - 1;
  $('viewsave').disabled = false;
  $('viewer').hidden = false;
}

function closeViewer(refresh) {
  if ($('viewer').hidden) return;
  $('viewer').hidden = true;
  clearStage();
  index = -1;
  if ((refresh || stale) && !$('gallery').hidden) renderGrid();
}

function step(d) {
  const i = index + d;
  if (i >= 0 && i < items.length) openViewer(i);
}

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

async function removeRecord(rec) {
  await store.del(rec.id);
  onChange();
}

async function deleteCurrent() {
  const rec = items[index];
  if (!rec) return;
  if (!(await ask('Delete this ' + (rec.type === 'video' ? 'video' : 'photo') + '? This cannot be undone.', 'Delete', 'Cancel', true))) return;
  try {
    await removeRecord(rec);
  } catch (e) {
    toast('Could not delete: ' + errText(e));
    return;
  }
  closeViewer(true);
}

async function saveCurrent() {
  const rec = items[index];
  if (!rec) return;
  // navigator.share must run directly inside the tap handler, so nothing is awaited before it.
  const name = fileNameFor(rec);
  const type = rec.blob.type || (rec.type === 'image' ? 'image/jpeg' : 'video/mp4');
  let file;
  try {
    file = new File([rec.blob], name, { type, lastModified: rec.created });
  } catch (e) {
    toast('Could not prepare the file: ' + errText(e));
    return;
  }
  let shared = false;
  if (navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      shared = true;
    } catch (e) {
      if (e && e.name === 'AbortError') return; // user closed the share sheet
      log('share failed', e);
    }
  }
  if (!shared) {
    // Fallback: hand the file to the browser's downloader.
    try {
      const a = el('a', { href: blobUrl(rec.blob), download: name });
      document.body.append(a);
      a.click();
      a.remove();
      shared = true;
    } catch (e) {
      toast('Could not save: ' + errText(e));
      return;
    }
  }
  if (await ask('Saved? Remove it from this temporary gallery now?', 'Remove', 'Keep')) {
    try {
      await removeRecord(rec);
      closeViewer(true);
    } catch (e) {
      toast('Could not remove: ' + errText(e));
    }
  }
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
  await renderGrid();
}
