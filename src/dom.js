// DOM helpers shared by the UI modules: icons, toast, confirm dialog, busy overlay.

import { $, el } from './util.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Line icons (24x24). Built with DOM calls, never from markup strings.
const ICONS = {
  flash: [['path', { d: 'M13 2 5 14h6l-1 8 9-12h-6l0-8z' }]],
  timer: [
    ['circle', { cx: 12, cy: 13.5, r: 7.5 }],
    ['path', { d: 'M12 9.5v4l2.5 2M9.5 2.5h5' }],
  ],
  settings: [
    ['path', { d: 'M4 7h9M17 7h3M4 12h3M11 12h9M4 17h10M18 17h2' }],
    ['circle', { cx: 15, cy: 7, r: 2 }],
    ['circle', { cx: 9, cy: 12, r: 2 }],
    ['circle', { cx: 16, cy: 17, r: 2 }],
  ],
  flip: [
    ['path', { d: 'M4.5 10a8 8 0 0 1 14-3.2L20 8.5M19.5 14a8 8 0 0 1-14 3.2L4 15.5' }],
    ['path', { d: 'M20 4.5v4h-4M4 19.5v-4h4' }],
  ],
  torch: [['path', { d: 'M8 3h8v3.5l-2 3V20a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V9.5l-2-3V3zM8 6.5h8M12 12v2' }]],
  filter: [
    ['circle', { cx: 9, cy: 9.5, r: 5.5 }],
    ['circle', { cx: 15, cy: 9.5, r: 5.5 }],
    ['circle', { cx: 12, cy: 14.5, r: 5.5 }],
  ],
  aspect: [['rect', { x: 4, y: 6, width: 16, height: 12, rx: 2 }]],
  // modes (shown in the rail on wide screens)
  lapse: [
    ['circle', { cx: 12, cy: 12, r: 8.5, 'stroke-dasharray': '1.6 2.85' }],
    ['path', { d: 'M12 7.5V12l3 2' }],
  ],
  slomo: [
    ['circle', { cx: 12, cy: 12, r: 8.5 }],
    ['circle', { cx: 12, cy: 12, r: 4, 'stroke-dasharray': '1.2 2.4' }],
  ],
  cinematic: [['path', { d: 'M4 10h16v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8zM4 10l-.6-3.2 15.7-3 .6 3.1L4 10M9 5.7l2.4 2.9M14 4.8l2.4 2.8' }]],
  video: [
    ['rect', { x: 2.5, y: 6.5, width: 13, height: 11, rx: 2.5 }],
    ['path', { d: 'm15.5 10.8 6-3.3v9l-6-3.3' }],
  ],
  photo: [
    ['path', { d: 'M5 7.5h2.6L9.2 5h5.6l1.6 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9.5a2 2 0 0 1 2-2z' }],
    ['circle', { cx: 12, cy: 13, r: 3.5 }],
  ],
  portrait: [
    ['circle', { cx: 12, cy: 8.5, r: 4 }],
    ['path', { d: 'M4.5 20c.6-4 3.6-6 7.5-6s6.9 2 7.5 6' }],
  ],
  night: [['path', { d: 'M20 14.2A8.3 8.3 0 0 1 9.8 4a8.3 8.3 0 1 0 10.2 10.2z' }]],
  pano: [['path', { d: 'M3 6.5c6 2 12 2 18 0v11c-6-2-12-2-18 0v-11z' }]],
  native: [
    ['rect', { x: 6.5, y: 2.5, width: 11, height: 19, rx: 2.5 }],
    ['path', { d: 'M10.5 5.5h3' }],
  ],
};

export function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of ICONS[name] || []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  }
  return svg;
}

/** Withdraw the address of a blob, a little later: Chrome can ask for a picture once more right after it was replaced. */
export const release = (url, ms = 1000) => setTimeout(() => URL.revokeObjectURL(url), ms);

let toastTimer = 0;
export function toast(message, ms = 2600) {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  say(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, ms);
}

let sayTimer = 0;
/** Have a screen reader say it. The line for that is always there: one that was hidden until now is not read out. */
function say(message) {
  const line = $('say');
  line.textContent = '';
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => (line.textContent = message), 80); // the same words twice are a change as well
}

let dialogResolve = null;
function closeDialog(value) {
  $('dialog').hidden = true;
  const r = dialogResolve;
  dialogResolve = null;
  if (r) r(value);
}

/** In-page confirm dialog. Resolves true (OK) or false (Cancel). */
export function ask(message, okLabel = 'OK', cancelLabel = 'Cancel', danger = false) {
  if (dialogResolve) closeDialog(false);
  $('dialogmsg').textContent = message;
  const yes = $('dialogyes');
  yes.textContent = okLabel;
  yes.className = 'pill ' + (danger ? 'danger' : 'primary');
  $('dialogno').textContent = cancelLabel;
  $('dialog').hidden = false;
  setTimeout(() => focusOn(danger ? $('dialogno') : yes), 0); // Enter must not delete anything by accident
  return new Promise((resolve) => {
    dialogResolve = resolve;
  });
}

export function initDialog() {
  $('dialogyes').addEventListener('click', () => closeDialog(true));
  $('dialogno').addEventListener('click', () => closeDialog(false));
  initLayers();
}

// ---------------------------------------------------------------------------------------------
// Sheets and the dialog lie on top of each other. Whoever opens or closes one only sets `hidden`; this part notices
// and does the rest: what is below the top one is out of reach for fingers, keys and screen readers, the focus goes
// into the top one and later back to where it came from, and Escape presses the button that closes it.

const LAYERS = ['gallery', 'viewer', 'settings', 'start', 'dialog']; // from the bottom up
let layers = []; // the open ones
const cameFrom = {}; // layer -> what had the focus when it opened
let byKey = false; // a keyboard was used last: show where the focus is

/** The class is for Safari before 18.4, which does not know focusVisible and would draw a ring after a tap as well. */
function usesKeys(yes) {
  byKey = yes;
  document.documentElement.classList.toggle('keys', yes);
}

/** layer -> the control that opens it. It gets the focus back, also when it was drawn anew in the meantime. */
export const openers = {
  gallery: () => $('gal'),
  settings: () => document.querySelector('.ctl[data-id="settings"]'),
};

const focusOn = (node) => node.focus({ preventScroll: true, focusVisible: byKey });

function initLayers() {
  const watch = new MutationObserver(relayer);
  for (const id of LAYERS) watch.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('pointerdown', () => usesKeys(false), true);
  document.addEventListener('keydown', (e) => {
    usesKeys(true);
    const top = layers[layers.length - 1];
    const close = e.key === 'Escape' && top && $(top).querySelector('[data-close]:not([hidden])');
    if (!close) return;
    e.preventDefault();
    close.click();
  });
  relayer();
}

function relayer() {
  const now = LAYERS.filter((id) => !$(id).hidden);
  const top = now[now.length - 1];
  const opened = now.filter((id) => !layers.includes(id));
  const closed = layers.filter((id) => !now.includes(id));
  layers = now;
  for (const id of opened) cameFrom[id] = document.activeElement;
  for (const id of ['app', 'update', ...LAYERS]) outOfReach($(id), !!top && id !== top);
  if (!opened.length && !closed.length) return;
  const moveFocus = () => {
    if (layers !== now) return;
    if (opened.includes(top)) {
      if (top !== 'dialog') focusOn($(top)); // ask() chooses a button
      return;
    }
    const id = closed[0];
    const back = [openers[id] && openers[id](), cameFrom[id], top && $(top)].find((n) => n && n.isConnected && n !== document.body && !n.closest('[inert], [hidden]'));
    if (back) focusOn(back);
  };
  // Two steps later, when everybody has reacted to the same tap: main.js takes one to bring the bar with the settings button up to date.
  setTimeout(() => setTimeout(moveFocus, 0), 0);
}

/** Before Safari 15.5 there is no inert: then at least a screen reader does not go there. */
function outOfReach(node, on) {
  if ('inert' in node) node.inert = on;
  else if (on) node.setAttribute('aria-hidden', 'true');
  else node.removeAttribute('aria-hidden');
}

export function setBusy(text) {
  const b = $('busy');
  if (text) {
    $('busytext').textContent = text;
    b.hidden = false;
    document.body.classList.add('busy');
  } else {
    b.hidden = true;
    document.body.classList.remove('busy');
  }
}

/** A labelled iOS-style switch row. */
export function switchRow(label, sub, value, onChange) {
  const sw = el('button', { class: 'switch', role: 'switch', 'aria-checked': String(!!value), 'aria-label': label });
  sw.addEventListener('click', async () => {
    const next = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', String(next));
    const result = await onChange(next);
    if (result === false) sw.setAttribute('aria-checked', String(!next)); // handler refused
  });
  return el('div', { class: 'row' }, el('span', { class: 'lbl' }, label, sub ? el('span', { class: 'sub', text: sub }) : null), sw);
}

/** A labelled segmented control row. options: [[value, label], ...] */
export function segRow(label, sub, options, value, onChange) {
  const seg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const mark = (at) =>
    buttons.forEach((x, i) => {
      x.classList.toggle('on', i === at);
      x.setAttribute('aria-checked', String(i === at));
      x.tabIndex = i === Math.max(0, at) ? 0 : -1; // Tab stops once per row, the arrow keys move inside it
    });
  const buttons = options.map(([v, text], i) => {
    const b = el('button', { text, role: 'radio' });
    b.addEventListener('click', () => {
      mark(i);
      onChange(v);
    });
    return b;
  });
  mark(options.findIndex(([v]) => v === value));
  seg.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length];
    next.focus();
    next.click();
  });
  seg.append(...buttons);
  return el('div', { class: 'row' }, el('span', { class: 'lbl' }, label, sub ? el('span', { class: 'sub', text: sub }) : null), seg);
}
