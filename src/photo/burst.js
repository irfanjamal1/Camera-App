// Burst merge: several hand-held frames of one scene become one cleaner picture.
//
// 1. A frame is split into luma (full size) and colour (half size, as the camera delivers it).
// 2. It is aligned to the reference tile by tile, coarse to fine, to a fraction of a pixel.
// 3. The noise level is measured from the frames themselves: the difference between two aligned
//    frames is pure noise wherever nothing moved. So nothing depends on the phone model.
// 4. Frames are averaged. Where one disagrees with the reference by more than noise explains
//    (something moved, or could not be aligned) it is left out there: no ghosts.
//
// Frames are folded in one at a time, so memory use hardly grows with their number.

import { BINS, DOWN, SEEN, differenceBands, fillGaps } from './finish.js';

const SPLIT_Y = SEEN + `
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
out vec4 o;
void main() {
  vec3 c = seen(textureLod(u_src, (gl_FragCoord.xy + u_origin) / u_srcSize, 0.0).rgb);
  o = vec4(dot(c, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);
}`;

const SPLIT_C = SEEN + `
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
out vec4 o;
void main() {
  vec3 c = seen(textureLod(u_src, (gl_FragCoord.xy * 2.0 + u_origin) / u_srcSize, 0.0).rgb); // mean of 2x2 pixels
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  o = vec4((c.b - y) / 1.772 + 0.50196, (c.r - y) / 1.402 + 0.50196, 0.0, 1.0);
}`;

/** Detail of a frame on a coarse grid: squared gradients at half size. Hand shake lowers it. */
const DETAIL = `
uniform sampler2D u_half;
out vec4 o;
void main() {
  ivec2 size = textureSize(u_half, 0);
  vec2 cell = vec2(size) / 16.0, start = floor(gl_FragCoord.xy) * cell;
  float s = 0.0;
  for (int i = 0; i < 256; i++) {
    ivec2 p = clamp(ivec2(start + (vec2(i % 16, i / 16) + 0.5) * cell / 16.0), ivec2(2), size - 3);
    float a = texelFetch(u_half, p + ivec2(1, 0), 0).r - texelFetch(u_half, p - ivec2(1, 0), 0).r;
    float b = texelFetch(u_half, p + ivec2(0, 1), 0).r - texelFetch(u_half, p - ivec2(0, 1), 0).r;
    s += min(a * a + b * b, 0.1);
  }
  o = vec4(sqrt(min(1.0, s / 256.0 * 16.0)), 0.0, 0.0, 1.0);
}`;

/** Block matching on one level. R: search range in pixels of that level. */
const alignSource = ({ radius, half, step }) => `
#define R ${radius}
#define N ${2 * radius + 1}
#define HALF ${half}
uniform sampler2D u_ref, u_cur, u_prev;
uniform float u_scale;  // full-size pixels per pixel of this level
uniform float u_stride; // distance between tiles in full-size pixels
uniform vec2 u_prevUv;  // full-size position -> coordinate in u_prev
uniform float u_known, u_stay;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_ref, 0) - 1;
  vec2 centre = gl_FragCoord.xy * u_stride;
  vec2 start = u_known * textureLod(u_prev, centre * u_prevUv, 0.0).xy / u_scale;
  ivec2 base = ivec2(floor(start + 0.5)), c = ivec2(floor(centre / u_scale));
  float cost[N * N];
  for (int i = 0; i < N * N; i++) cost[i] = 0.0;
  for (int y = -HALF; y < HALF; y++) {
    for (int x = -HALF; x < HALF; x++) {
      ivec2 p = clamp(c + ivec2(x, y) * ${step}, ivec2(0), last);
      float r = texelFetch(u_ref, p, 0).r;
      for (int i = 0; i < N * N; i++) {
        float d = texelFetch(u_cur, clamp(p + base + ivec2(i % N - R, i / N - R), ivec2(0), last), 0).r - r;
        cost[i] += d * d;
      }
    }
  }
  float low = 1e9;
  int best = 0;
  for (int i = 0; i < N * N; i++) {
    vec2 d = vec2(base + ivec2(i % N - R, i / N - R)) - start;
    cost[i] = cost[i] / float(4 * HALF * HALF) + u_stay * dot(d, d); // without texture, trust the coarser level
    if (cost[i] < low) { low = cost[i]; best = i; }
  }
  int bx = best % N, by = best / N;
  vec2 sub = vec2(0.0);
  if (bx > 0 && by > 0 && bx < N - 1 && by < N - 1) {
    // around its minimum the squared difference is a paraboloid: solve for the exact position
    float l = cost[best - 1], r = cost[best + 1], u = cost[best - N], d = cost[best + N];
    float fxy = (cost[best + N + 1] - cost[best - N + 1] - cost[best + N - 1] + cost[best - N - 1]) * 0.25;
    float fxx = l - 2.0 * low + r, fyy = u - 2.0 * low + d, fx = (r - l) * 0.5, fy = (d - u) * 0.5;
    float det = fxx * fyy - fxy * fxy;
    if (det > 1e-12 && fxx > 0.0 && fyy > 0.0) sub = clamp(-vec2(fyy * fx - fxy * fy, fxx * fy - fxy * fx) / det, -0.6, 0.6);
  }
  o = vec4((vec2(base + ivec2(bx - R, by - R)) + sub) * u_scale, 0.0, 1.0);
}`;

/**
 * Last step: solve for the exact shift (Lucas-Kanade) instead of trying candidates. Brightness changes along
 * the gradient tell how far the tile still has to move; two rounds settle it to a few hundredths of a pixel.
 */
const REFINE = `
uniform sampler2D u_ref, u_cur, u_prev;
uniform float u_scale, u_stride, u_calm;
uniform vec2 u_prevUv;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_ref, 0)), centre = gl_FragCoord.xy * u_stride;
  vec2 d0 = textureLod(u_prev, centre * u_prevUv, 0.0).xy / u_scale, d = d0, c = floor(centre / u_scale) + 0.5;
  for (int round = 0; round < 2; round++) {
    vec3 m = vec3(u_calm, 0.0, u_calm);
    vec2 r = vec2(0.0);
    for (int i = 0; i < 128; i++) {
      int y = i / 8;
      vec2 p = c + vec2(float(i % 8) * 4.0 - 15.0 + float(y % 2) * 2.0, float(y) * 2.0 - 15.0);
      vec2 g = 0.5 * vec2(textureLod(u_ref, (p + vec2(1.0, 0.0)) * px, 0.0).r - textureLod(u_ref, (p - vec2(1.0, 0.0)) * px, 0.0).r,
                          textureLod(u_ref, (p + vec2(0.0, 1.0)) * px, 0.0).r - textureLod(u_ref, (p - vec2(0.0, 1.0)) * px, 0.0).r);
      float t = textureLod(u_cur, (p + d) * px, 0.0).r - textureLod(u_ref, p * px, 0.0).r;
      m += vec3(g.x * g.x, g.x * g.y, g.y * g.y);
      r += g * t;
    }
    d -= vec2(m.z * r.x - m.y * r.y, m.x * r.y - m.y * r.x) / max(m.x * m.z - m.y * m.y, 1e-12);
    d = clamp(d, d0 - 2.0, d0 + 2.0);
  }
  o = vec4(d * u_scale, 0.0, 1.0);
}`;

/** 3x3 median of the motion field: removes single wrong tiles, keeps the borders of moving parts. */
const MEDIAN = `
uniform sampler2D u_flow;
out vec4 o;
#define S(a, b) { vec2 t = min(a, b); b = max(a, b); a = t; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_flow, 0) - 1;
  vec2 v[9];
  for (int i = 0; i < 9; i++) v[i] = texelFetch(u_flow, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).xy;
  S(v[1], v[2]) S(v[4], v[5]) S(v[7], v[8]) S(v[0], v[1]) S(v[3], v[4]) S(v[6], v[7]) S(v[1], v[2]) S(v[4], v[5]) S(v[7], v[8])
  S(v[0], v[3]) S(v[5], v[8]) S(v[4], v[7]) S(v[3], v[6]) S(v[1], v[4]) S(v[2], v[5]) S(v[4], v[7]) S(v[4], v[2]) S(v[6], v[4]) S(v[4], v[2])
  o = vec4(v[4], 0.0, 1.0);
}`;

/** Brightness drift between frames (exposure control, flickering lamps) on a 4x4 grid; motion does not count. */
const DRIFT = `
uniform sampler2D u_ref, u_cur, u_flow;
uniform vec2 u_size, u_flowUv;
out vec4 o;
void main() {
  float s = 0.0, n = 0.0;
  for (int i = 0; i < 256; i++) {
    vec2 p = (floor(gl_FragCoord.xy) + (vec2(i % 16, i / 16) + 0.5) / 16.0) * 0.25 * u_size;
    float d = textureLod(u_ref, p / u_size, 0.0).r - textureLod(u_cur, (p + textureLod(u_flow, p * u_flowUv, 0.0).xy) / u_size, 0.0).r;
    float w = max(0.0, 1.0 - d * d * 400.0);
    s += w * d; n += w;
  }
  o = vec4(clamp(s / max(n, 32.0), -0.04, 0.04), 0.0, 0.0, 1.0);
}`;

const WARP = `
uniform sampler2D u_flow; uniform vec2 u_size, u_flowUv;
vec2 moved(vec2 p) { return p + textureLod(u_flow, p * u_flowUv, 0.0).xy; }`;

/** Signed difference between the aligned frame and the reference at half size, lightly smoothed; and brightness. */
const DIFF = WARP + `
uniform sampler2D u_ref, u_cur, u_refC, u_curC, u_drift;
out vec4 o;
float tent(sampler2D t, vec2 p) {
  return 0.25 * (textureLod(t, (p + vec2(-1.0, -1.0)) / u_size, 0.0).r + textureLod(t, (p + vec2(1.0, -1.0)) / u_size, 0.0).r
               + textureLod(t, (p + vec2(-1.0, 1.0)) / u_size, 0.0).r + textureLod(t, (p + vec2(1.0, 1.0)) / u_size, 0.0).r);
}
void main() {
  vec2 p = gl_FragCoord.xy * 2.0, q = moved(p);
  float r = tent(u_ref, p);
  float dy = tent(u_cur, q) + textureLod(u_drift, p / u_size, 0.0).r - r;
  vec2 dc = textureLod(u_curC, q / u_size, 0.0).rg - textureLod(u_refC, p / u_size, 0.0).rg;
  o = vec4(clamp(0.50196 + 4.0 * vec3(dy, dc), 0.0, 1.0), r);
}`;

/** Per 16x16 block: mean absolute difference (fine, coarse, colour) and brightness. */
const STATS = `
uniform sampler2D u_diff, u_wide;
out vec4 o;
void main() {
  vec2 b = floor(gl_FragCoord.xy) * 8.0, size = vec2(textureSize(u_diff, 0));
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    vec2 uv = (b + vec2(i % 4, i / 4) * 2.0 + 0.5) / size;
    vec4 a = textureLod(u_diff, uv, 0.0);
    s += vec4(abs(a.r - 0.50196), abs(textureLod(u_wide, uv, 0.0).r - 0.50196), max(abs(a.g - 0.50196), abs(a.b - 0.50196)), a.a);
  }
  s /= 16.0;
  o = vec4(sqrt(s.rgb * 2.0), s.a); // the root gives small differences finer steps
}`;

/** How far a frame can be trusted at each place. 1: agrees with the reference. 0: something moved. */
const TRUST = WARP + `
uniform sampler2D u_diff, u_wide;
uniform vec4 u_sigma[${BINS}]; // noise per brightness step: fine, coarse, colour
uniform vec2 u_range;
out vec4 o;
void main() {
  vec2 size = vec2(textureSize(u_diff, 0)), uv = gl_FragCoord.xy / size, px = 1.0 / size;
  vec4 a = textureLod(u_diff, uv, 0.0);
  float k = clamp(a.a * ${BINS}.0 - 0.5, 0.0, ${BINS - 1}.0);
  int i = int(k);
  vec4 s = mix(u_sigma[i], u_sigma[min(i + 1, ${BINS - 1})], fract(k));
  // A small misalignment on an edge is not motion: allow for it.
  float gx = textureLod(u_diff, uv + vec2(px.x, 0.0), 0.0).a - textureLod(u_diff, uv - vec2(px.x, 0.0), 0.0).a;
  float gy = textureLod(u_diff, uv + vec2(0.0, px.y), 0.0).a - textureLod(u_diff, uv - vec2(0.0, px.y), 0.0).a;
  float edge = 0.0036 * (gx * gx + gy * gy);
  vec3 d = 0.25 * abs(vec3(a.r, textureLod(u_wide, uv, 0.0).r, 0.50196 + max(abs(a.g - 0.50196), abs(a.b - 0.50196))) - 0.50196);
  vec3 n = d / sqrt(s.xyz * s.xyz + edge * vec3(1.0, 0.0625, 0.0625));
  vec2 q = moved(gl_FragCoord.xy * 2.0);
  float inside = step(2.0, min(min(q.x, q.y), min(u_size.x - q.x, u_size.y - q.y)));
  o = vec4((1.0 - smoothstep(u_range.x, u_range.y, max(n.x, max(n.y, n.z)))) * inside, 0.0, 0.0, 1.0);
}`;

/** Smallest trust in the neighbourhood, so the rim of a moving thing is left out as well. */
const ERODE = `
uniform sampler2D u_trust;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_trust, 0) - 1;
  float m = 1.0;
  for (int i = 0; i < 9; i++) m = min(m, texelFetch(u_trust, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).r);
  o = vec4(m, 0.0, 0.0, 1.0);
}`;

/** Catmull-Rom sampling (five bilinear reads): averaging shifted frames must not soften the picture. */
const CUBIC = `
float cubic(sampler2D t, vec2 p, vec2 size) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (1.5 * f - 2.5), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (0.5 * f - 0.5);
  vec2 w = w1 + w2, a = (c - 1.0) / size, b = (c + w2 / w) / size, d = (c + 2.0) / size;
  vec4 e = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
  float m = w.x * w.y;
  return (textureLod(t, b, 0.0).r * m + textureLod(t, vec2(b.x, a.y), 0.0).r * e.x + textureLod(t, vec2(a.x, b.y), 0.0).r * e.y
        + textureLod(t, vec2(d.x, b.y), 0.0).r * e.z + textureLod(t, vec2(b.x, d.y), 0.0).r * e.w) / (m + e.x + e.y + e.z + e.w);
}`;

const ADD_Y = WARP + CUBIC + `
uniform sampler2D u_cur, u_trust, u_drift; uniform float u_weight;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float w = u_weight * textureLod(u_trust, p / u_size, 0.0).r;
  o = vec4(w < 0.002 ? 0.0 : w * (cubic(u_cur, moved(p), u_size) + textureLod(u_drift, p / u_size, 0.0).r), 0.0, 0.0, 0.0);
}`;

const ADD_C = WARP + `
uniform sampler2D u_curC, u_trust; uniform float u_weight;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  float w = u_weight * textureLod(u_trust, p / u_size, 0.0).r;
  o = w < 0.002 ? vec4(0.0) : vec4(w * textureLod(u_curC, moved(p) / u_size, 0.0).rg, w, 0.0);
}`;

const FIRST = `
uniform sampler2D u_t; uniform float u_count;
out vec4 o;
void main() { vec4 c = texelFetch(u_t, ivec2(gl_FragCoord.xy), 0); o = vec4(c.rg, u_count, 0.0); }`;

/** Full-size difference to the reference: what it holds is noise, band by band (measured once per burst). */
const RESIDUE_Y = WARP + CUBIC + `
uniform sampler2D u_ref, u_cur, u_trust;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(textureLod(u_trust, p / u_size, 0.0).r * (cubic(u_cur, moved(p), u_size) - texelFetch(u_ref, ivec2(p), 0).r), 0.0, 0.0, 1.0);
}`;
const RESIDUE_C = WARP + `
uniform sampler2D u_refC, u_curC, u_trust;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  o = vec4(textureLod(u_trust, p / u_size, 0.0).r * (textureLod(u_curC, moved(p) / u_size, 0.0).rg - texelFetch(u_refC, ivec2(gl_FragCoord.xy), 0).rg), 0.0, 1.0);
}`;

/** Alignment steps, coarse to fine: pyramid level, tile distance; search range, half tile size, sample step. */
const STEPS = [
  { level: 5, stride: 4, radius: 5, half: 4, step: 1 }, // 160 pixels each way
  { level: 3, stride: 8, radius: 3, half: 4, step: 2 },
  { level: 1, stride: 16 }, // refined, not searched
];

export function compileBurst(g) {
  const p = {
    splitY: g.compile('splitY', SPLIT_Y), splitC: g.compile('splitC', SPLIT_C), down: g.compile('down', DOWN), detail: g.compile('detail', DETAIL), median: g.compile('median', MEDIAN),
    drift: g.compile('drift', DRIFT), diff: g.compile('diff', DIFF), stats: g.compile('stats', STATS), trust: g.compile('trust', TRUST), erode: g.compile('erode', ERODE),
    addY: g.compile('addY', ADD_Y), addC: g.compile('addC', ADD_C), first: g.compile('first', FIRST), residueY: g.compile('residueY', RESIDUE_Y), residueC: g.compile('residueC', RESIDUE_C),
  };
  for (const s of STEPS) p['align' + s.level] = g.compile('align' + s.level, s.radius ? alignSource(s) : REFINE);
  return p;
}

const MOVED = 110; // coarse difference in the statistics, about 6 of 255 levels: no noise is that coarse and that strong

/**
 * Noise level per brightness step from block statistics of a difference image.
 * @returns {number[][] & {lost: number}} [fine, coarse, colour] for every step, as standard deviations of the difference; lost: steps
 *          that say nothing about noise, because most of them has moved
 */
export function noiseLevels(px) {
  const lists = Array.from({ length: BINS }, () => [[], [], []]);
  const moved = new Array(BINS).fill(0);
  for (let i = 0; i < px.length; i += 4) {
    const l = px[i + 3];
    if (l < 3 || l > 250) continue; // clipped areas have no noise to measure
    const step = (l * BINS) >> 8;
    for (let c = 0; c < 3; c++) lists[step][c].push(px[i + c]);
    if (px[i + 1] > MOVED) moved[step]++;
  }
  // Cameras hand out whole numbers, and phones smooth colour until little but the rounding is left. Differences of that
  // size are no sign of motion, however quiet most of the picture is.
  const floor = [0.0012, 0.0008, 0.002];
  // With more than this TRUST could reject nothing any more: it needs 4.2 times the noise, and DIFF ends at 0.1245.
  const most = [0.029, 0.0127, 0.029]; // coarse noise is always far weaker
  const out = lists.map((step, b) => step.map((v, c) => {
    if (v.length < 24) return NaN;
    const part = moved[b] / v.length;
    if (part > 0.6) return Infinity; // says nothing about noise, see below
    v.sort((a, b) => a - b);
    const m = v[Math.floor(v.length * 0.3 * (1 - 1.5 * part))] / 255; // blocks with motion are at the other end
    return Math.min(most[c], Math.max(floor[c], ((m * m) / 8) * 1.2533 * 1.08)); // undo the encoding; mean deviation -> standard deviation
  }));
  // Where most of a step has moved, further than the search reaches, its differences are motion and not noise. Taken for noise
  // they would let everything in: a multiple exposure. Such a step gets the lowest level of the others.
  const lost = out.filter((row) => row[0] === Infinity).length;
  for (let c = 0; c < 3; c++) {
    const known = out.map((row) => row[c]).filter(Number.isFinite);
    for (const row of out) if (row[c] === Infinity) row[c] = known.length ? Math.min(...known) : 0.006;
  }
  for (const row of fillGaps(out, 0.01)) row[2] = Math.max(row[2], row[0] / 2); // noise in the brightness disturbs the colour too
  return Object.assign(out, { lost });
}

export class Burst {
  /**
   * @param {import('./gl.js').Gpu} g
   * @param {{w: number, h: number, rect: {x: number, y: number, w: number, h: number}, gamma?: number}} o frame size and the part to keep
   */
  constructor(g, { w, h, rect, gamma = 1, range = [2.2, 4.2], stay = 2e-5, calm = 2e-3 }) {
    this.g = g;
    this.p = compileBurst(g);
    this.w = w;
    this.h = h;
    this.gamma = gamma;
    this.range = range;
    this.stay = stay; // how much a tile without texture holds on to the coarser level
    this.calm = calm; // the same for the last step
    this.x = Math.max(0, Math.round(rect.x));
    this.y = Math.max(0, Math.round(rect.y));
    this.W = Math.floor(Math.min(rect.w, w - this.x) / 2) * 2;
    this.H = Math.floor(Math.min(rect.h, h - this.y) / 2) * 2;
    this.steps = STEPS.filter((s) => Math.min(this.W, this.H) >> s.level >= 8);
    this.used = 0;
    this.sigma = null;
    this.bands = null;
    this.flow = null; // motion of the previous frame: a good first guess for the next one
  }

  /** Take over a frame: split it and keep the parts. The source can be released right after this call. */
  split(source) {
    const { g, p, W, H } = this;
    const from = { u_src: g.upload(source, this.w, this.h), u_origin: [this.x, this.y], u_srcSize: [this.w, this.h], u_gamma: this.gamma };
    const part = { y: g.texture(W, H, 'r8'), c: g.texture(W / 2, H / 2, 'rg8'), l: [] };
    g.pass(p.splitY, part.y, from);
    g.pass(p.splitC, part.c, from);
    let t = part.y;
    for (let i = 1; i <= this.steps[0].level; i++) {
      const next = g.texture((t.w + 1) >> 1, (t.h + 1) >> 1, i === 1 ? 'r8' : 'r16f');
      g.pass(p.down, next, { u_t: t });
      part.l[i] = t = next;
    }
    part.bytes = part.y.bytes + part.c.bytes + part.l.reduce((s, x) => s + x.bytes, 0);
    return part;
  }

  drop(part) {
    this.g.free(part.y, part.c, ...part.l);
  }

  /** Which of these frames is the sharpest? A later one has to be clearly better than the first. */
  async sharpest(parts) {
    const { g, p } = this;
    const maps = parts.map((part) => {
      const t = g.texture(16, 16, 'rgba8', true);
      g.pass(p.detail, t, { u_half: part.l[1] || part.y });
      return t;
    });
    const px = [];
    for (const t of maps) px.push(await g.read(t));
    g.free(...maps);
    const total = px.map((a) => a.reduce((s, v, i) => (i % 4 ? s : s + v * v), 0));
    let best = 0;
    for (let i = 1; i < total.length; i++) if (total[i] > total[best] * 1.03) best = i;
    this.best = best;
    return best;
  }

  /** The reference: the finished picture shows exactly this moment. */
  begin(part) {
    const { g, p, W, H } = this;
    this.ref = part;
    this.sumY = g.texture(W, H, 'r16f');
    this.sumC = g.texture(W / 2, H / 2, 'rgba16f');
    g.pass(p.first, this.sumY, { u_t: part.y, u_count: 0 });
    g.pass(p.first, this.sumC, { u_t: part.c, u_count: 1 });
    this.used = 1;
  }

  _align(part) {
    const { g, p, W, H } = this;
    let prev = this.flow;
    let prevUv = this.flowUv;
    for (const s of this.steps) {
      const ref = this.ref.l[s.level];
      const scale = 1 << s.level;
      const stride = s.stride * scale;
      const gw = Math.ceil(W / stride);
      const gh = Math.ceil(H / stride);
      const raw = g.texture(gw, gh, 'rgba16f');
      const flow = g.texture(gw, gh, 'rgba16f');
      g.pass(p['align' + s.level], raw, {
        u_ref: ref, u_cur: part.l[s.level], u_prev: prev || ref, u_scale: scale, u_stride: stride, u_prevUv: prevUv || [0, 0], u_known: prev ? 1 : 0, u_stay: this.stay, u_calm: this.calm,
      });
      g.pass(p.median, flow, { u_flow: raw });
      g.free(raw, prev);
      prev = flow;
      prevUv = [1 / (stride * gw), 1 / (stride * gh)];
    }
    this.flow = prev;
    this.flowUv = prevUv;
  }

  /** Fold in one more frame and release it. */
  async add(part, weight = 1) {
    try {
      await this._add(part, weight);
      this.used++;
    } finally {
      this.drop(part);
    }
  }

  async _add(part, weight) {
    const { g, p, W, H, ref } = this;
    this._align(part);
    const at = { u_flow: this.flow, u_flowUv: this.flowUv, u_size: [W, H] };
    const drift = g.texture(4, 4, 'r16f');
    const lv = Math.min(3, part.l.length - 1);
    g.pass(p.drift, drift, { ...at, u_ref: ref.l[lv], u_cur: part.l[lv] });
    const diff = g.texture(W / 2, H / 2, 'rgba8');
    const quarter = g.texture(Math.ceil(W / 4), Math.ceil(H / 4), 'rgba8');
    const wide = g.texture(Math.ceil(W / 8), Math.ceil(H / 8), 'rgba8');
    g.pass(p.diff, diff, { ...at, u_ref: ref.y, u_cur: part.y, u_refC: ref.c, u_curC: part.c, u_drift: drift });
    g.pass(p.down, quarter, { u_t: diff });
    g.pass(p.down, wide, { u_t: quarter });
    if (!this.sigma || this.sigma.lost) {
      const stats = g.texture(W / 16, H / 16, 'rgba8', true);
      g.pass(p.stats, stats, { u_diff: diff, u_wide: wide });
      const levels = noiseLevels(await g.read(stats));
      g.free(stats);
      // What had moved in one frame, say because the phone was not held still yet, may tell in the next.
      if (!this.sigma || levels.lost < this.sigma.lost) this.sigma = levels;
    }
    const raw = g.texture(W / 2, H / 2, 'r8');
    const trust = g.texture(W / 2, H / 2, 'r8');
    g.pass(p.trust, raw, { ...at, u_diff: diff, u_wide: wide, u_sigma: this.sigma.flatMap((r) => [...r, 0]), u_range: this.range });
    g.pass(p.erode, trust, { u_trust: raw });
    g.free(diff, quarter, wide, raw);
    if (!this.bands) {
      const dy = g.texture(W, H, 'r16f');
      const dc = g.texture(W / 2, H / 2, 'rg16f');
      g.pass(p.residueY, dy, { ...at, u_ref: ref.y, u_cur: part.y, u_trust: trust });
      g.pass(p.residueC, dc, { ...at, u_refC: ref.c, u_curC: part.c, u_trust: trust });
      this.bands = await differenceBands(g, dy, dc, ref.l[ref.l.length - 1], trust); // null: nothing stood still, the next frame may do
    }
    g.pass(p.addY, this.sumY, { ...at, u_cur: part.y, u_trust: trust, u_drift: drift, u_weight: weight }, true);
    g.pass(p.addC, this.sumC, { ...at, u_curC: part.c, u_trust: trust, u_weight: weight }, true);
    g.free(drift, trust);
  }

  /** Noise of a single frame at medium brightness, in 0..255: decides how many frames are worth taking. */
  get grain() {
    return this.bands ? this.bands.grain * 255 : 0;
  }

  /** Give back everything that is still held. */
  release() {
    if (this.ref) this.drop(this.ref);
    this.g.free(this.flow, this.sumY, this.sumC);
    this.ref = this.flow = null;
  }

  /** Sums ready for finishing: luma x weight, and (colour x weight, weight). */
  result() {
    this.drop(this.ref);
    this.g.free(this.flow);
    this.ref = this.flow = null;
    return { y: this.sumY, c: this.sumC, W: this.W, H: this.H, frames: this.used, bands: this.bands };
  }
}
