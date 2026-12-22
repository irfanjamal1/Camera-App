// Makes QR codes for the tests (byte mode, versions 1 to 10). Not part of the app.
// Returns rows of booleans, true = dark module, without the quiet zone.

const ECC = {
  L: { bits: 1, per: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18], blocks: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4] },
  M: { bits: 0, per: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26], blocks: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5] },
  Q: { bits: 3, per: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24], blocks: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8] },
  H: { bits: 2, per: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28], blocks: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8] },
};

const aligned = (ver) => (ver > 1 ? Math.floor(ver / 7) + 2 : 0);

function rawCodewords(ver) {
  let bits = (16 * ver + 128) * ver + 64;
  const n = aligned(ver);
  if (n) bits -= (25 * n - 10) * n - 55;
  if (ver >= 7) bits -= 36;
  return bits >> 3;
}

function gfMul(a, b) {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >> 7) * 0x11d);
    r ^= ((b >> i) & 1) * a;
  }
  return r;
}

function errorWords(data, count) {
  const gen = new Array(count - 1).fill(0).concat(1);
  let root = 1;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      gen[j] = gfMul(gen[j], root);
      if (j + 1 < count) gen[j] ^= gen[j + 1];
    }
    root = gfMul(root, 2);
  }
  const rest = new Array(count).fill(0);
  for (const b of data) {
    const f = b ^ rest.shift();
    rest.push(0);
    gen.forEach((g, i) => (rest[i] ^= gfMul(g, f)));
  }
  return rest;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Rough version of the standard's penalty: long runs, blocks and patterns that look like a corner mark. */
function penalty(m) {
  const n = m.length;
  let p = 0;
  for (const get of [(a, b) => m[a][b], (a, b) => m[b][a]]) {
    for (let a = 0; a < n; a++) {
      let line = '';
      for (let b = 0; b < n; b++) line += get(a, b) ? '1' : '0';
      for (const run of line.match(/1{5,}|0{5,}/g) || []) p += run.length - 2;
      p += 40 * (line.split('00001011101').length + line.split('10111010000').length - 2);
    }
  }
  for (let y = 1; y < n; y++) for (let x = 1; x < n; x++) if (m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
  return p;
}

export function qrCode(text, level = 'M') {
  const bytes = [...new TextEncoder().encode(text)];
  const ecc = ECC[level];
  let ver = 1;
  const room = (v) => rawCodewords(v) - ecc.per[v - 1] * ecc.blocks[v - 1];
  while (ver <= 10 && 4 + (ver < 10 ? 8 : 16) + bytes.length * 8 > room(ver) * 8) ver++;
  if (ver > 10) throw new Error('text too long');

  // data bits
  let bits = '0100' + bytes.length.toString(2).padStart(ver < 10 ? 8 : 16, '0') + bytes.map((b) => b.toString(2).padStart(8, '0')).join('');
  const total = room(ver) * 8;
  bits += '0'.repeat(Math.min(4, total - bits.length));
  bits += '0'.repeat((8 - (bits.length % 8)) % 8);
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let pad = 0xec; data.length < room(ver); pad ^= 0xec ^ 0x11) data.push(pad);

  // blocks, error correction, interleaving
  const blocks = ecc.blocks[ver - 1];
  const per = ecc.per[ver - 1];
  const raw = rawCodewords(ver);
  const short = blocks - (raw % blocks);
  const shortLen = Math.floor(raw / blocks) - per;
  const parts = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const d = data.slice(k, (k += shortLen + (i < short ? 0 : 1)));
    parts.push({ d, e: errorWords(d, per) });
  }
  const words = [];
  for (let i = 0; i <= shortLen; i++) for (const b of parts) if (i < b.d.length) words.push(b.d[i]);
  for (let i = 0; i < per; i++) for (const b of parts) words.push(b.e[i]);

  // fixed patterns
  const n = ver * 4 + 17;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, v) => {
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    m[y][x] = v;
    fixed[y][x] = true;
  };
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy, ![2, 4].includes(Math.max(Math.abs(dx), Math.abs(dy))));
  }
  const count = aligned(ver);
  const step = count ? Math.ceil((n - 13) / (count * 2 - 2)) * 2 : 0;
  const centres = count ? [6, ...Array.from({ length: count - 1 }, (_, i) => n - 7 - (count - 2 - i) * step)] : [];
  centres.forEach((cy, i) =>
    centres.forEach((cx, j) => {
      if ((!i && !j) || (!i && j === count - 1) || (i === count - 1 && !j)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    })
  );
  const format = (mask) => {
    const d = (ecc.bits << 3) | mask;
    let r = d;
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >> 9) * 0x537);
    const f = ((d << 10) | r) ^ 0x5412;
    const bit = (i) => ((f >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  format(0);
  if (ver >= 7) {
    let r = ver;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >> 11) * 0x1f25);
    const v = (ver << 12) | r;
    for (let i = 0; i < 18; i++) {
      const bit = ((v >> i) & 1) === 1;
      set(n - 11 + (i % 3), Math.floor(i / 3), bit);
      set(Math.floor(i / 3), n - 11 + (i % 3), bit);
    }
  }

  // data, bottom right upwards in columns of two
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? n - 1 - v : v;
        if (fixed[y][x] || k >= words.length * 8) continue;
        m[y][x] = ((words[k >> 3] >> (7 - (k & 7))) & 1) === 1;
        k++;
      }
    }
  }
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    format(mask);
    const t = m.map((row, y) => row.map((v, x) => (fixed[y][x] ? v : v !== MASKS[mask](x, y))));
    const p = penalty(t);
    if (!best || p < best.p) best = { p, t };
  }
  return best.t;
}
