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

let toastTimer = 0;
export function toast(message, ms = 2600) {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, ms);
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
  return new Promise((resolve) => {
    dialogResolve = resolve;
  });
}

export function initDialog() {
  $('dialogyes').addEventListener('click', () => closeDialog(true));
  $('dialogno').addEventListener('click', () => closeDialog(false));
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
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': label });
  const buttons = options.map(([v, text]) => {
    const b = el('button', { text, class: v === value ? 'on' : '' });
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.classList.toggle('on', x === b));
      onChange(v);
    });
    return b;
  });
  seg.append(...buttons);
  return el('div', { class: 'row' }, el('span', { class: 'lbl' }, label, sub ? el('span', { class: 'sub', text: sub }) : null), seg);
}
