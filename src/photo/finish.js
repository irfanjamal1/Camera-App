// Finishing: turns merged frames, or a single one, into the final picture.
//
// The picture is split into bands from fine to coarse (a Laplacian pyramid). The noise in every band is
// known because it was measured, so each place is smoothed exactly as much as its noise calls for
// (a local Wiener filter), and detail that clearly rises above the noise is strengthened.
// Tone: a smooth map that follows edges lifts shadows and holds highlights without halos.

export const BINS = 8; // brightness steps of the noise model
const LEVELS = 4; // bands that are filtered, for luma and for colour

/**
 * Camera values as the page shows them. iOS converts the colours of a video frame when it draws it on a 2D canvas,
 * but not on the way into WebGL. u_gamma: 1 no conversion, 1.96 BT.709 the way Apple reads it, 2.22 BT.709 by the book.
 */
export const SEEN = `
uniform float u_gamma;
vec3 seen(vec3 c) {
  if (u_gamma < 1.5) return c;
  vec3 l = u_gamma < 2.1 ? pow(max(c, 1e-4), vec3(1.961)) : mix(c / 4.5, pow((c + 0.099) / 1.099, vec3(1.0 / 0.45)), step(0.081, c));
  return mix(l * 12.92, 1.055 * pow(max(l, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
}`;

/** The same for one number. */
export function seen(c, gamma) {
  if (gamma < 1.5) return c;
  const l = gamma < 2.1 ? c ** 1.961 : c < 0.081 ? c / 4.5 : ((c + 0.099) / 1.099) ** (1 / 0.45);
  return l < 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
}

/** Half size with a 1-3-3-1 filter (four bilinear reads). The matching step up is plain bilinear. */
export const DOWN = `
uniform sampler2D u_t;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_t, 0)), p = gl_FragCoord.xy * 2.0;
  o = 0.25 * (textureLod(u_t, (p + vec2(-0.75, -0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, -0.75)) * px, 0.0)
            + textureLod(u_t, (p + vec2(-0.75, 0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, 0.75)) * px, 0.0));
}`;

/** The same place in a texture of half the size. */
const UP = `
vec4 up(sampler2D t, vec2 p) { return textureLod(t, p * 0.5 / vec2(textureSize(t, 0)), 0.0); }`;

const RESOLVE_Y = UP + `
uniform sampler2D u_y, u_c;
out vec4 o;
void main() { o = vec4(texelFetch(u_y, ivec2(gl_FragCoord.xy), 0).r / max(up(u_c, gl_FragCoord.xy).b, 0.01), 0.0, 0.0, 1.0); }`;

const RESOLVE_C = `
uniform sampler2D u_c;
out vec4 o;
void main() { vec4 c = texelFetch(u_c, ivec2(gl_FragCoord.xy), 0); o = vec4(c.rg / max(c.b, 0.01) - 0.50196, 0.0, 1.0); }`;

/** Local energy of a band at half its size: mean square over 4x4 pixels, times 1000. */
const ENERGY = UP + `
uniform sampler2D u_fine, u_coarse;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) * 2, last = textureSize(u_fine, 0) - 1;
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    ivec2 p = clamp(c + ivec2(i % 4 - 1, i / 4 - 1), ivec2(0), last);
    vec4 b = texelFetch(u_fine, p, 0) - up(u_coarse, vec2(p) + 0.5);
    s += b * b;
  }
  o = s * 62.5;
}`;

/** How much of a band to keep, from its local energy and the noise expected at that brightness. */
const KEEP = UP + `
uniform sampler2D u_energy, u_sum;
uniform vec4 u_noise[${BINS}];
uniform vec2 u_size; // of the band
uniform float u_kill;
uniform int u_band;
float noise(float y) {
  float k = clamp(y * ${BINS}.0 - 0.5, 0.0, ${BINS - 1}.0);
  int i = int(k);
  float n = mix(u_noise[i], u_noise[min(i + 1, ${BINS - 1})], fract(k))[u_band];
  return n * n * 1000.0;
}
float keep(float y, vec2 p) {
  vec2 e = up(u_energy, p).rg;
  float s = max(e.r, e.g), n = u_kill * noise(y) / max(textureLod(u_sum, p / u_size, 0.0).b, 1.0);
  return max(s - n, 0.0) / max(s, 1e-6);
}`;

/** A band after smoothing and sharpening. A little grain stays (u_rest): perfectly smooth areas look painted. */
const REFINE = `
uniform float u_boost, u_limit, u_rest;
float refine(float b, float k) { float r = b / u_limit; return b * (mix(u_rest, 1.0, k) + u_boost * k * k / (1.0 + r * r)); }`;

const UP_Y = KEEP + REFINE + `
uniform sampler2D u_fine, u_coarse, u_done;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float base = up(u_coarse, p).r;
  o = vec4(up(u_done, p).r + refine(texelFetch(u_fine, ivec2(p), 0).r - base, keep(base, p)), 0.0, 0.0, 1.0);
}`;

const UP_C = KEEP + `
uniform sampler2D u_fine, u_coarse, u_done, u_luma;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(up(u_done, p).rg + (texelFetch(u_fine, ivec2(p), 0).rg - up(u_coarse, p).rg) * keep(textureLod(u_luma, p / u_size, 0.0).r, p), 0.0, 1.0);
}`;

/** Mean absolute value of a band per block, for measuring noise. */
const BAND = UP + `
uniform sampler2D u_fine, u_coarse; uniform float u_block;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_fine, 0) - 1;
  float s = 0.0;
  for (int i = 0; i < 64; i++) {
    ivec2 p = min(ivec2((floor(gl_FragCoord.xy) + vec2(i % 8, i / 8) / 8.0) * u_block), last);
    vec4 d = abs(texelFetch(u_fine, p, 0) - up(u_coarse, vec2(p) + 0.5));
    s += max(d.r, d.g);
  }
  o = vec4(sqrt(min(1.0, s / 8.0)), 0.0, 0.0, 1.0);
}`;

/** The picture in small, for tone and statistics. */
const SMALL = `
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() { o = vec4(textureLod(u_t, gl_FragCoord.xy / u_size, 0.0).r, 0.0, 0.0, 1.0); }`;

const OUTPUT = `
uniform float u_mirror, u_height, u_width;
uniform vec4 u_m0, u_m1, u_m2; // colour filter by rows, offsets in 0..1
out vec4 o;
vec2 place() { return vec2(u_mirror > 0.5 ? u_width - gl_FragCoord.x : gl_FragCoord.x, u_height - gl_FragCoord.y); }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void put(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  o = vec4(vec3(dot(u_m0.rgb, c) + u_m0.a, dot(u_m1.rgb, c) + u_m1.a, dot(u_m2.rgb, c) + u_m2.a) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

const FINAL = KEEP + REFINE + OUTPUT + `
uniform sampler2D u_fine, u_coarse, u_done, u_chroma, u_map;
uniform float u_black, u_colour, u_knee;
// Black point with a soft toe: the darkest tones of the picture become black, nothing is cut off.
float toe(float y) { return y * y * (1.0 + u_black) / (y + u_black + 1e-5); }
void main() {
  vec2 p = place();
  float base = up(u_coarse, p).r, low = up(u_done, p).r;
  float raw = max(low + refine(texelFetch(u_fine, ivec2(p), 0).r - base, keep(base, p)), 0.0), y = toe(raw);
  low = toe(max(low, 0.0));
  // light added here, in stops: a linear function of the local brightness (guided filter)
  vec2 m = textureLod(u_map, p / u_size, 0.0).rg;
  float top = exp2(clamp(m.r * low + m.g, -1.0, 2.5)), z = y * top;
  if (z > u_knee && top > 1.0) {
    // Soft shoulder: everything up to white finds room above the knee, and white stays white.
    float t = min((z - u_knee) / (top - u_knee), 1.0), s = (top - u_knee) / max(1.0 - u_knee, 1e-3);
    z = u_knee + (1.0 - u_knee) * t * s / (1.0 + (s - 1.0) * t);
  }
  vec2 c = up(u_chroma, p).rg * mix(1.0, z / max(raw, 1e-3), 0.85) * u_colour;
  put(vec3(z + 1.402 * c.y, z - 0.344136 * c.x - 0.714136 * c.y, z + 1.772 * c.x));
}`;

/** Straight from the camera frame, for when nothing but a filter is wanted. */
const PLAIN = SEEN + OUTPUT + `
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
void main() { put(seen(textureLod(u_src, (place() + u_origin) / u_srcSize, 0.0).rgb)); }`;

/** A camera frame in very small: mean of 8x8 samples per pixel. */
const MEAN = `
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() {
  vec3 s = vec3(0.0);
  for (int i = 0; i < 64; i++) s += textureLod(u_t, (floor(gl_FragCoord.xy) + (vec2(i % 8, i / 8) + 0.5) / 8.0) / u_size, 0.0).rgb;
  o = vec4(s / 64.0, 1.0);
}`;

export function compileFinish(g) {
  const list = { resolveY: RESOLVE_Y, resolveC: RESOLVE_C, down: DOWN, energy: ENERGY, upY: UP_Y, upC: UP_C, band: BAND, small: SMALL, final: FINAL, plain: PLAIN, mean: MEAN };
  const p = {};
  for (const key in list) p[key] = g.compile(key, list[key]);
  return p;
}

const half = (n) => (n + 1) >> 1;

/** [the picture, half size, quarter size, ...] */
function pyramid(g, p, top, levels) {
  const list = [top];
  for (let i = 0; i < levels; i++) {
    const t = g.texture(half(list[i].w), half(list[i].h), top.format);
    g.pass(p.down, t, { u_t: list[i] });
    list.push(t);
  }
  return list;
}

/** A small grey picture in memory. */
class Thumb {
  constructor(px, w, h) {
    this.w = w;
    this.h = h;
    this.y = new Float32Array(w * h);
    for (let i = 0; i < this.y.length; i++) this.y[i] = px[i * 4] / 255;
  }

  at(u, v) {
    return this.y[Math.min(this.h - 1, Math.floor(v * this.h)) * this.w + Math.min(this.w - 1, Math.floor(u * this.w))];
  }
}

/** A texture in small. @param {object} pass the program: small takes single points, mean the mean of every place */
async function thumb(g, pass, t, { w, h } = t) {
  const s = g.texture(w, h, 'rgba8', true);
  g.pass(pass, s, { u_t: t, u_size: [w, h] });
  const px = await g.read(s);
  g.free(s);
  return new Thumb(px, w, h);
}

/** Brightness steps that do not occur in the picture borrow from the nearest one that does. */
export function fillGaps(table, otherwise) {
  for (let c = 0; c < table[0].length; c++) {
    const known = table.map((row, i) => [i, row[c]]).filter((x) => Number.isFinite(x[1]));
    table.forEach((row, i) => {
      if (!Number.isFinite(row[c])) row[c] = known.length ? known.reduce((a, x) => (Math.abs(x[0] - i) < Math.abs(a[0] - i) ? x : a))[1] : otherwise;
    });
  }
  return table;
}

/**
 * Noise (standard deviation) of every band for each brightness step.
 * @param {number} share which part of the blocks counts as flat: few in a picture, more in a difference
 * @param {Thumb | null} trust of a difference: where the two frames were not taken for the same, it holds no noise. A step in which
 *        hardly anything stood still is -1: what the others have is no limit for its noise, see settle()
 */
async function measureBands(g, p, pyr, light, share, scale, trust = null) {
  const out = Array.from({ length: BINS }, () => new Array(LEVELS).fill(NaN));
  const maps = [];
  for (let l = 0; l < LEVELS; l++) {
    const block = l === 0 ? 16 : 8;
    const t = g.texture(pyr[l].w / block, pyr[l].h / block, 'rgba8', true);
    g.pass(p.band, t, { u_fine: pyr[l], u_coarse: pyr[l + 1], u_block: block });
    maps.push(t);
  }
  for (let l = 0; l < LEVELS; l++) {
    const { w, h } = maps[l];
    const px = await g.read(maps[l]);
    const bins = Array.from({ length: BINS }, () => []);
    const moved = new Array(BINS).fill(0);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = light.at((x + 0.5) / w, (y + 0.5) / h);
        if (!(v > 0.01 && v < 0.985)) continue; // clipped areas have no noise
        const b = Math.min(BINS - 1, Math.floor(v * BINS));
        if (trust && trust.at((x + 0.5) / w, (y + 0.5) / h) < 0.5) moved[b]++;
        else bins[b].push(px[(y * w + x) * 4]);
      }
    }
    bins.forEach((list, b) => {
      // Where nearly all of a step has moved, the few places that agree do so by chance, and hold too little noise.
      if (moved[b] >= 12 && (list.length < 12 || moved[b] > 9 * list.length)) out[b][l] = -1;
      if (list.length < 12 || out[b][l] < 0) return;
      list.sort((a, c) => a - c);
      const q = list[Math.floor(list.length * share)] / 255;
      out[b][l] = ((q * q) / 8) * 1.2533 * scale; // undo the encoding; mean deviation -> standard deviation
    });
  }
  g.free(...maps);
  return fillGaps(out, trust ? NaN : 0);
}

/** Per-frame noise of every band, from the difference of two aligned frames (takes over both textures). null: hardly anything stood still. */
export async function differenceBands(g, dy, dc, small, trusted) {
  const p = compileFinish(g);
  const light = await thumb(g, p.small, small);
  const trust = await thumb(g, p.mean, trusted, small);
  const Y = pyramid(g, p, dy, LEVELS);
  const C = pyramid(g, p, dc, LEVELS);
  const out = { y: await measureBands(g, p, Y, light, 0.4, Math.SQRT1_2, trust), c: await measureBands(g, p, C, light, 0.4, Math.SQRT1_2, trust) };
  g.free(...Y, ...C);
  const [grain] = fillGaps(out.y.map(([v]) => [v < 0 ? NaN : v]), NaN)[3]; // at medium brightness, or what comes nearest to it
  return grain >= 0 ? { ...out, grain } : null;
}

/** A single picture cannot tell fine texture from noise. No camera frame is noisier than this, band by band. */
const WORST = { y: [0.075, 0.035, 0.016, 0.009], c: [0.05, 0.04, 0.03, 0.02] };

/**
 * Two measurements of the same noise. The difference between frames is blind to noise that is the same in
 * both (the phone's own processing carries it over); flat areas of the result show all that is left, but
 * mistake fine texture for noise. So: the first, raised by the second, within limits.
 */
function settle(between, flat, frames) {
  const root = Math.sqrt(frames);
  const one = (name) => flat[name].map((row, b) => row.map((f, l) => {
    const d = between ? between[name][b][l] : NaN;
    return d >= 0 ? Math.min(Math.max(d, f * root), d * 1.5) : Math.min(f, WORST[name][l]); // -1, NaN: the frames did not tell
  }));
  return { y: one('y'), c: one('c') };
}

function box(src, w, h, r) {
  const n = 2 * r + 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[o + Math.max(0, Math.min(w - 1, k))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / n;
      s += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/**
 * How much light each place gains, in stops, as a guided filter of the brightness: gain = a * brightness + b.
 * @param {{w: number, h: number, y: Float32Array}} small
 * @param {{lift: number, target: number, most: number, hold: number, black: number}} t lift: shadows; target: wanted mean brightness; most: highest overall gain; hold: highlights; black: deepest black point
 */
export function toneMap({ w, h, y: raw }, t) {
  const n = w * h;
  const black = Math.min(t.black, Math.max(0, Float32Array.from(raw).sort()[Math.floor(0.004 * n)] - 0.008));
  const y = raw.map((v) => (v * v * (1 + black)) / (v + black + 1e-5)); // as in the shader
  const sorted = Float32Array.from(y).sort();
  const q = (f) => sorted[Math.min(n - 1, Math.floor(f * n))];
  const middle = 0.5 * (y.reduce((a, b) => a + b, 0) / n + q(0.5));
  // Overall exposure: only up, and only as far as the bright end leaves room.
  const room = 0.92 / Math.max(q(0.99), 0.05);
  const gain = Math.max(1, Math.min(t.most, 1 + (Math.min(room, t.target / Math.max(middle, 0.01)) - 1) * 0.8));
  // Shadows gain more, the darker the dark end of the picture is.
  const dark = Math.max(0, 1 - (q(0.1) * gain) / 0.3);
  const lift = t.lift * (0.35 + 0.65 * dark);
  const want = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const b = Math.min(1, y[i] * gain);
    want[i] = Math.log2(gain * (1 + lift * (1 - b) ** 3) * (1 - t.hold * 0.43 * Math.max(0, b - 0.72)));
  }
  const r = Math.max(2, Math.round(Math.max(w, h) / 24));
  const product = (a, b) => a.map((v, i) => v * b[i]);
  const my = box(y, w, h, r);
  const mw = box(want, w, h, r);
  const myy = box(product(y, y), w, h, r);
  const myw = box(product(y, want), w, h, r);
  const a = my.map((m, i) => (myw[i] - m * mw[i]) / (myy[i] - m * m + 0.012));
  const b = mw.map((m, i) => m - a[i] * my[i]);
  const ma = box(a, w, h, r);
  const mb = box(b, w, h, r);
  const map = new Uint16Array(n * 2);
  for (let i = 0; i < n; i++) {
    map[i * 2] = toHalf(ma[i]);
    map[i * 2 + 1] = toHalf(mb[i]);
  }
  return { map, w, h, gain, lift, black };
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** Number -> 16-bit float. */
export function toHalf(v) {
  f32[0] = v;
  const sign = (u32[0] >>> 16) & 0x8000;
  const exp = ((u32[0] >>> 23) & 255) - 112;
  const frac = u32[0] & 0x7fffff;
  if (exp <= 0) return exp < -10 ? sign : sign | ((frac | 0x800000) >> (14 - exp));
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | (frac >> 13);
}

/** kill: smoothing, rest: grain that stays, boost: sharpening (all from fine to coarse), limit: edges stronger than this are sharpened less. */
export const LOOKS = {
  photo: { kill: [1.2, 1.2, 1.2, 1.0], boost: [0.4, 0.25, 0.08, 0], limit: 0.07, rest: [0.3, 0.25, 0.15, 0.1], killC: [1.4, 1.4, 1.4, 1.2], colour: 1, knee: 0.86, tone: { lift: 0.32, target: 0.4, most: 1.35, hold: 0, black: 0.03 } },
  night: { kill: [1.3, 1.3, 1.3, 1.1], boost: [0.45, 0.3, 0.1, 0], limit: 0.07, rest: [0.3, 0.25, 0.15, 0.1], killC: [1.6, 1.6, 1.6, 1.4], colour: 1, knee: 0.84, tone: { lift: 1.1, target: 0.38, most: 3.2, hold: 0, black: 0.03 } },
  plain: { kill: [1.2, 1.2, 1.2, 1.0], boost: [0, 0, 0, 0], limit: 0.07, rest: [0.3, 0.25, 0.15, 0.1], killC: [1.4, 1.4, 1.4, 1.2], colour: 1, knee: 1, tone: null },
};

const SAME = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const outputs = (o, W, H) => {
  const m = o.matrix || SAME;
  return { u_mirror: o.mirror ? 1 : 0, u_width: W, u_height: H, u_m0: [m[0], m[1], m[2], m[3] / 255], u_m1: [m[4], m[5], m[6], m[7] / 255], u_m2: [m[8], m[9], m[10], m[11] / 255] };
};

/** One frame, cropped, mirrored and with its colour filter, onto g.canvas. */
export function plain(g, source, { w, h, rect, gamma = 1, matrix, mirror }) {
  const p = compileFinish(g);
  g.resize(rect.w, rect.h);
  g.pass(p.plain, null, { u_src: g.upload(source, w, h), u_origin: [rect.x, rect.y], u_srcSize: [w, h], u_gamma: gamma, ...outputs({ matrix, mirror }, rect.w, rect.h) });
}

/**
 * Finish a merge. The picture is drawn on g.canvas and handed to `show`.
 * @param {{y: object, c: object, W: number, H: number, frames: number, bands: object | null}} m result() of a Burst; its textures are released
 * @param {{look?: object, matrix?: number[], mirror?: boolean, check?: () => void, show?: (canvas: OffscreenCanvas) => void}} o
 *        check: may stop the work by throwing; show: called right after the last pass, while the canvas holds the picture
 */
export async function finish(g, m, o = {}) {
  const p = compileFinish(g);
  const look = o.look || LOOKS.photo;
  const { W, H } = m;
  const y0 = g.texture(W, H, 'r16f');
  const c0 = g.texture(W / 2, H / 2, 'rg16f');
  g.pass(p.resolveY, y0, { u_y: m.y, u_c: m.c });
  g.pass(p.resolveC, c0, { u_c: m.c });
  g.free(m.y);
  const Y = pyramid(g, p, y0, LEVELS + 1);
  const C = pyramid(g, p, c0, LEVELS);
  const small = await thumb(g, p.small, Y[LEVELS + 1]);
  const flat = { y: await measureBands(g, p, Y, small, 0.12, 1), c: await measureBands(g, p, C, small, 0.12, 1) };
  if (o.check) o.check();
  const noise = settle(m.bands, flat, m.frames);
  const tone = toneMap(small, look.tone || { lift: 0, target: 0, most: 1, hold: 0, black: 0 });
  const map = g.texture(tone.w, tone.h, 'rg16f');
  g.data(map, tone.map);

  // Colour first (half size), then luma, each from the coarsest band to the finest.
  let chroma = C[LEVELS];
  for (let l = LEVELS - 1; l >= 0; l--) {
    const { w, h } = C[l];
    const e = g.texture(half(w), half(h), 'rg16f');
    const t = g.texture(w, h, 'rg16f');
    g.pass(p.energy, e, { u_fine: C[l], u_coarse: C[l + 1] });
    g.pass(p.upC, t, { u_fine: C[l], u_coarse: C[l + 1], u_done: chroma, u_energy: e, u_sum: m.c, u_luma: Y[l + 2], u_noise: noise.c.flat(), u_kill: look.killC[l], u_band: l, u_size: [w, h] });
    g.free(e, chroma);
    chroma = t;
  }
  g.free(...C);
  let done = Y[LEVELS];
  for (let l = LEVELS - 1; l >= 0; l--) {
    const { w, h } = Y[l];
    const e = g.texture(half(w), half(h), 'r16f');
    g.pass(p.energy, e, { u_fine: Y[l], u_coarse: Y[l + 1] });
    const band = { u_fine: Y[l], u_coarse: Y[l + 1], u_done: done, u_energy: e, u_sum: m.c, u_noise: noise.y.flat(), u_kill: look.kill[l], u_boost: look.boost[l], u_limit: look.limit, u_rest: look.rest[l], u_band: l, u_size: [w, h] };
    if (l > 0) {
      const t = g.texture(w, h, 'r16f');
      g.pass(p.upY, t, band);
      if (done !== Y[LEVELS]) g.free(done);
      done = t;
    } else {
      g.resize(W, H);
      g.pass(p.final, null, { ...band, u_chroma: chroma, u_map: map, u_black: tone.black, u_colour: look.colour, u_knee: look.knee, ...outputs(o, W, H) });
      g.free(...Y, done, chroma, map, m.c);
      if (o.show) o.show(g.canvas);
    }
    g.free(e);
  }
  return { gain: tone.gain, lift: tone.lift, black: tone.black, noise };
}
