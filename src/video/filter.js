// The picture part of Enhance, on the graphics processor: motion between frames, noise, and the finished picture.
//
// 1. A frame is split into luma (full size) and colour (half size, as it is stored in the file).
// 2. Every tile of 16 x 16 pixels finds its place in the frame before, coarse to fine, to a fraction of a pixel.
// 3. The cleaned frame before is moved into place and averaged with the new one. Where the two disagree by more
//    than noise explains (something moved, or was hidden before) the new frame is taken as it is: no ghosts.
//    The noise level comes from the frames themselves: their difference where nothing moved is pure noise.
// 4. Cleaned frames wait in a queue until the camera path ahead is known; then each is drawn, steadied, sharpened
//    and toned in a single pass.
//
// Luma and colour are kept with 8 bits and a fresh dither every time: that costs 0.6 of a brightness step in noise
// (far below what the encoder adds) and half the memory of floating point.

export const BINS = 8; // brightness steps of the noise model

const LUMA = 'const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);'; // BT.709, the matrix of the files

const DITHER = `
uniform float u_seed;
float dither() { vec3 q = fract(vec3(gl_FragCoord.xyx + u_seed * vec3(7.13, 3.71, 7.13)) * 0.1031); q += dot(q, q.yzx + 33.33); return (fract((q.x + q.y) * q.z) - 0.5) / 255.0; }`;

const SPLIT_Y = LUMA + `
uniform sampler2D u_src;
out vec4 o;
void main() { o = vec4(dot(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb, LUMA), 0.0, 0.0, 1.0); }`;

const SPLIT_C = LUMA + `
uniform sampler2D u_src; uniform vec2 u_size;
out vec4 o;
void main() {
  vec3 c = textureLod(u_src, gl_FragCoord.xy * 2.0 / u_size, 0.0).rgb; // mean of 2x2 pixels
  float y = dot(c, LUMA);
  o = vec4((c.b - y) / 1.8556 + 0.50196, (c.r - y) / 1.5748 + 0.50196, 0.0, 1.0);
}`;

/** Half size with a 1-3-3-1 filter (four bilinear reads). */
const DOWN = `
uniform sampler2D u_t;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_t, 0)), p = gl_FragCoord.xy * 2.0;
  o = 0.25 * (textureLod(u_t, (p + vec2(-0.75, -0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, -0.75)) * px, 0.0)
            + textureLod(u_t, (p + vec2(-0.75, 0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, 0.75)) * px, 0.0));
}`;

/** Block matching on one level: which shift makes a tile of the new frame look like the frame before. */
const searchSource = (radius) => `
#define R ${radius}
#define N ${2 * radius + 1}
uniform sampler2D u_new, u_old, u_hint;
uniform float u_scale;  // full-size pixels per pixel of this level
uniform float u_stride; // distance between tiles in full-size pixels
uniform vec2 u_hintUv;  // full-size position -> coordinate in u_hint
uniform float u_known, u_stay;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_new, 0) - 1;
  vec2 centre = gl_FragCoord.xy * u_stride;
  vec2 start = u_known * textureLod(u_hint, centre * u_hintUv, 0.0).xy / u_scale;
  ivec2 base = ivec2(floor(start + 0.5)), c = ivec2(floor(centre / u_scale));
  float cost[N * N];
  for (int i = 0; i < N * N; i++) cost[i] = 0.0;
  for (int y = -4; y < 4; y++) {
    for (int x = -4; x < 4; x++) {
      ivec2 p = clamp(c + ivec2(x, y), ivec2(0), last);
      float r = texelFetch(u_new, p, 0).r;
      for (int i = 0; i < N * N; i++) {
        float d = texelFetch(u_old, clamp(p + base + ivec2(i % N - R, i / N - R), ivec2(0), last), 0).r - r;
        cost[i] += min(d * d, 0.02);
      }
    }
  }
  float low = 1e9;
  int best = 0;
  for (int i = 0; i < N * N; i++) {
    vec2 d = vec2(base + ivec2(i % N - R, i / N - R)) - start;
    cost[i] = cost[i] / 64.0 + u_stay * dot(d, d); // without texture, trust the coarser level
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
 * Last step. Each tile first takes the best of the coarse shifts around it (so the rim of a moving thing goes with
 * the thing or with the background, not with the mean of both), then solves for the exact shift (Lucas-Kanade).
 * Gradients come from the cleaned frame, so noise does not bend the result. b: how much texture there was.
 */
const REFINE = `
uniform sampler2D u_new, u_old, u_hint;
uniform float u_scale, u_stride, u_calm, u_soft;
uniform vec2 u_hintUv, u_hintStep;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_new, 0)), centre = gl_FragCoord.xy * u_stride, c = floor(centre / u_scale) + 0.5, d0 = vec2(0.0);
  float low = 1e9;
  for (int k = 0; k < 6; k++) {
    vec2 at = k == 0 ? vec2(0.0) : k < 5 ? vec2(k == 1 || k == 3 ? -0.75 : 0.75, k < 3 ? -0.75 : 0.75) : vec2(0.0);
    vec2 v = k == 5 ? vec2(0.0) : textureLod(u_hint, centre * u_hintUv + at * u_hintStep, 0.0).xy / u_scale;
    float s = 0.0;
    for (int i = 0; i < 32; i++) {
      vec2 p = c + vec2(float(i % 4) * 4.0 - 7.0 + float((i / 4) % 2) * 2.0, float(i / 4) * 2.0 - 7.0);
      s += min(abs(textureLod(u_old, (p + v) * px, 0.0).r - textureLod(u_new, p * px, 0.0).r), 0.1);
    }
    s = s * (k == 0 ? 0.9 : 1.0) + (k == 0 ? 0.0 : 0.02); // in doubt the smooth field
    if (s < low) { low = s; d0 = v; }
  }
  vec2 d = d0;
  float sure = 0.0;
  for (int round = 0; round < 3; round++) {
    vec3 m = vec3(u_calm, 0.0, u_calm);
    vec2 r = vec2(0.0);
    for (int i = 0; i < 64; i++) {
      int y = i / 8;
      vec2 p = c + vec2(float(i % 8) * 3.0 - 11.25 + float(y % 2) * 1.5, float(y) * 3.0 - 10.5), q = p + d;
      vec2 g = 0.5 * vec2(textureLod(u_old, (q + vec2(1.0, 0.0)) * px, 0.0).r - textureLod(u_old, (q - vec2(1.0, 0.0)) * px, 0.0).r,
                          textureLod(u_old, (q + vec2(0.0, 1.0)) * px, 0.0).r - textureLod(u_old, (q - vec2(0.0, 1.0)) * px, 0.0).r);
      float t = textureLod(u_old, q * px, 0.0).r - textureLod(u_new, p * px, 0.0).r;
      float w = u_soft / (u_soft + t * t); // what does not move with the tile counts less
      m += w * vec3(g.x * g.x, g.x * g.y, g.y * g.y);
      r += w * g * t;
    }
    float det = m.x * m.z - m.y * m.y, tr = m.x + m.z;
    d -= vec2(m.z * r.x - m.y * r.y, m.x * r.y - m.y * r.x) / max(det, 1e-12);
    d = clamp(d, d0 - 1.5, d0 + 1.5);
    sure = det / max(tr, 1e-9) - 0.5 * u_calm;
  }
  o = vec4(d * u_scale, max(sure, 0.0), 1.0);
}`;

const FLOW = `
uniform sampler2D u_flow; uniform vec2 u_size, u_flowUv;
vec2 moved(vec2 p) { return p + textureLod(u_flow, p * u_flowUv, 0.0).xy; }`;

/** Brightness drift between frames (exposure control, flickering lamps) on a 4x4 grid; motion does not count. */
const DRIFT = FLOW + `
uniform sampler2D u_new, u_old;
out vec4 o;
void main() {
  float s = 0.0, n = 0.0;
  for (int i = 0; i < 256; i++) {
    vec2 p = (floor(gl_FragCoord.xy) + (vec2(i % 16, i / 16) + 0.5) / 16.0) * 0.25 * u_size;
    float a = textureLod(u_new, p / u_size, 0.0).r, d = a - textureLod(u_old, moved(p) / u_size, 0.0).r;
    float w = max(0.0, 1.0 - d * d * 400.0) * step(a, 0.97);
    s += w * d; n += w;
  }
  o = vec4(clamp(s / max(n, 32.0), -0.03, 0.03), 0.0, 0.0, 1.0);
}`;

/** The new frame against the one before, moved into place, at half size: difference with sign, its size, colour; brightness. */
const DIFF = FLOW + `
uniform sampler2D u_new, u_old, u_newC, u_oldC, u_drift;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0, q = moved(p) / u_size;
  p /= u_size;
  float a = textureLod(u_new, p, 0.0).r;
  float dy = textureLod(u_old, q, 0.0).r + textureLod(u_drift, p, 0.0).r - a;
  vec2 dc = abs(textureLod(u_oldC, q, 0.0).rg - textureLod(u_newC, p, 0.0).rg);
  o = vec4(0.50196 + 4.0 * dy, 4.0 * abs(dy), 4.0 * max(dc.r, dc.g), a);
}`;

/** Per tile: mean absolute difference (fine, coarse, colour) and brightness. Read back for the noise level and the tone. */
const STATS = `
uniform sampler2D u_diff, u_wide; uniform float u_cell;
out vec4 o;
void main() {
  vec2 b = floor(gl_FragCoord.xy) * u_cell, size = vec2(textureSize(u_diff, 0));
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    vec2 uv = (b + (vec2(i % 4, i / 4) + 0.25) * 0.25 * u_cell) / size;
    vec4 a = textureLod(u_diff, uv, 0.0);
    s += vec4(a.g, abs(textureLod(u_wide, uv, 0.0).r - 0.50196), a.b, a.a);
  }
  s /= 16.0;
  o = vec4(sqrt(s.rgb * 2.0), s.a); // the root gives small differences finer steps
}`;

/** The motion of every tile in 12 + 12 bits (a sixteenth of a pixel, 128 pixels each way at 1080p) and how sure it is. */
const PACK = `
uniform sampler2D u_flow; uniform float u_unit;
out vec4 o;
void main() {
  vec4 f = texelFetch(u_flow, ivec2(gl_FragCoord.xy), 0);
  vec2 v = clamp(floor(f.xy / u_unit * 16.0 + 2048.5), 0.0, 4095.0), hi = floor(v / 256.0);
  o = vec4(v - hi * 256.0, hi.x * 16.0 + hi.y, floor(255.0 * f.z / (f.z + 0.02) + 0.5)) / 255.0;
}`;

/** How far the frame before can be trusted at each place. 1: agrees with the new one. 0: something moved. */
const TRUST = FLOW + `
uniform sampler2D u_diff, u_wide;
uniform vec4 u_sigma[${BINS}]; // noise per brightness step: fine, coarse, colour
uniform vec2 u_range; uniform float u_edge;
out vec4 o;
void main() {
  vec2 size = vec2(textureSize(u_diff, 0)), uv = gl_FragCoord.xy / size, px = 1.0 / size;
  // mean over about 4x4 pixels: a single noisy one proves nothing
  vec4 a = 0.25 * (textureLod(u_diff, uv + px * vec2(-1.0, -0.5), 0.0) + textureLod(u_diff, uv + px * vec2(0.5, -1.0), 0.0)
                 + textureLod(u_diff, uv + px * vec2(1.0, 0.5), 0.0) + textureLod(u_diff, uv + px * vec2(-0.5, 1.0), 0.0));
  vec4 b = textureLod(u_wide, uv, 0.0);
  float k = clamp(a.a * ${BINS}.0 - 0.5, 0.0, ${BINS - 1}.0);
  int i = int(k);
  vec4 s = mix(u_sigma[i], u_sigma[min(i + 1, ${BINS - 1})], fract(k));
  // A small misalignment on an edge is not motion: allow for it.
  float gx = textureLod(u_diff, uv + vec2(px.x, 0.0), 0.0).a - textureLod(u_diff, uv - vec2(px.x, 0.0), 0.0).a;
  float gy = textureLod(u_diff, uv + vec2(0.0, px.y), 0.0).a - textureLod(u_diff, uv - vec2(0.0, px.y), 0.0).a;
  float edge = u_edge * (gx * gx + gy * gy);
  vec3 d = 0.25 * vec3(a.g, abs(b.r - 0.50196), b.b);
  vec3 n = d / sqrt(s.xyz * s.xyz + edge * vec3(1.0, 0.0625, 0.0625));
  vec2 q = moved(gl_FragCoord.xy * 2.0);
  float inside = step(1.0, min(min(q.x, q.y), min(u_size.x - q.x, u_size.y - q.y)));
  o = vec4((1.0 - smoothstep(u_range.x, u_range.y, max(n.x, max(n.y, n.z)))) * inside, 0.0, 0.0, 1.0);
}`;

/** The number of frames behind every place: the trusted part of what the frame before had, plus the new one. In 32nds. */
const COUNT = FLOW + `
uniform sampler2D u_trust, u_count; uniform float u_most, u_first;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_trust, 0) - 1;
  float m = 1.0;
  for (int i = 0; i < 9; i++) m = min(m, texelFetch(u_trust, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).r); // the rim of a moving thing is left out as well
  float n = 32.0 * textureLod(u_count, moved(gl_FragCoord.xy * 2.0) / u_size, 0.0).r;
  o = vec4((u_first > 0.5 ? 1.0 : 1.0 + m * min(n, u_most - 1.0)) / 32.0, 0.0, 0.0, 1.0);
}`;

/** Sampling between pixels with five bilinear reads. SHARP -0.5 is Catmull-Rom; a little more makes up for repeated moves. */
const CUBIC = `
vec4 cubic(sampler2D t, vec2 p, vec2 size, float a) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = a * f * (1.0 + f * (f - 2.0)), w1 = 1.0 + f * f * ((a + 2.0) * f - (a + 3.0)), w3 = a * f * f * (1.0 - f), w2 = 1.0 - w0 - w1 - w3;
  vec2 w = w1 + w2, l = (c - 1.0) / size, m = (c + w2 / w) / size, r = (c + 2.0) / size;
  vec4 e = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
  float k = w.x * w.y;
  return (textureLod(t, m, 0.0) * k + textureLod(t, vec2(m.x, l.y), 0.0) * e.x + textureLod(t, vec2(l.x, m.y), 0.0) * e.y
        + textureLod(t, vec2(r.x, m.y), 0.0) * e.z + textureLod(t, vec2(m.x, r.y), 0.0) * e.w) / (k + e.x + e.y + e.z + e.w);
}`;

const BLEND_Y = FLOW + CUBIC + DITHER + `
uniform sampler2D u_new, u_old, u_count, u_drift; uniform float u_most, u_sharp;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float n = min(32.0 * textureLod(u_count, p / u_size, 0.0).r, u_most), y = texelFetch(u_new, ivec2(p), 0).r;
  if (n > 1.01) y += (1.0 - 1.0 / n) * (cubic(u_old, moved(p), u_size, u_sharp).r + textureLod(u_drift, p / u_size, 0.0).r - y);
  o = vec4(y + dither(), 0.0, 0.0, 1.0);
}`;

const BLEND_C = FLOW + CUBIC + DITHER + `
uniform sampler2D u_new, u_old, u_count; uniform float u_most;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  float n = min(32.0 * textureLod(u_count, p / u_size, 0.0).r, u_most);
  vec2 c = texelFetch(u_new, ivec2(gl_FragCoord.xy), 0).rg;
  if (n > 1.01) c += (1.0 - 1.0 / n) * (cubic(u_old, moved(p) * 0.5, u_size * 0.5, -0.5).rg - c);
  o = vec4(c + dither(), n / 32.0, 1.0);
}`;

/**
 * The finished picture: moved along the calm path, small noise damped, detail strengthened, tone. One read of the
 * result per pixel, so nothing is softened twice.
 */
const SHOW = CUBIC + DITHER + `
uniform sampler2D u_y, u_c;
uniform vec2 u_size;
uniform vec3 u_vx, u_vy; // output pixel -> input pixel, from the middle of the picture
uniform vec4 u_noise[${BINS}];
uniform float u_boost, u_limit, u_rest;
uniform vec4 u_tone; // black point, gain, lift of the shadows, 1: use them
out vec4 o;
void main() {
  vec3 q = vec3(gl_FragCoord.x - 0.5 * u_size.x, 0.5 * u_size.y - gl_FragCoord.y, 1.0);
  vec2 p = vec2(dot(u_vx, q), dot(u_vy, q)) + 0.5 * u_size, px = 1.0 / u_size;
  float y = cubic(u_y, p, u_size, -0.5).r;
  float low = 0.25 * (textureLod(u_y, (p + vec2(-1.5, -0.5)) * px, 0.0).r + textureLod(u_y, (p + vec2(0.5, -1.5)) * px, 0.0).r
                    + textureLod(u_y, (p + vec2(1.5, 0.5)) * px, 0.0).r + textureLod(u_y, (p + vec2(-0.5, 1.5)) * px, 0.0).r);
  vec4 c = cubic(u_c, p * 0.5, u_size * 0.5, -0.5);
  // What is left of the noise here: less, the more frames were averaged. Detail counts as such once it rises above that.
  float k = clamp(low * ${BINS}.0 - 0.5, 0.0, ${BINS - 1}.0);
  int i = int(k);
  float s = mix(u_noise[i].x, u_noise[min(i + 1, ${BINS - 1})].x, fract(k));
  float d = y - low, e = d * d / (d * d + s * s / max(32.0 * c.b, 1.0)), r = d / u_limit;
  float raw = max(low + d * (mix(u_rest, 1.0, e) + u_boost * e * e / (1.0 + r * r)), 0.0);
  // black point with a soft toe, light in the middle and the shadows, a soft shoulder instead of clipping
  float z = raw;
  if (u_tone.w > 0.5) {
    z = raw * raw * (1.0 + u_tone.x) / (raw + u_tone.x + 1e-5);
    float b = min(1.0, z * u_tone.y);
    float top = u_tone.y * (1.0 + u_tone.z * (1.0 - b) * (1.0 - b) * (1.0 - b));
    z *= top;
    if (z > 0.86 && top > 1.0) { float t = min((z - 0.86) / (top - 0.86), 1.0), s = (top - 0.86) / 0.14; z = 0.86 + 0.14 * t * s / (1.0 + (s - 1.0) * t); } // white stays white
  }
  vec2 h = (c.rg - 0.50196) * mix(1.0, z / max(raw, 1e-3), 0.85); // colour goes along, so the hue stays
  o = vec4(vec3(z + 1.5748 * h.y, z - 0.18733 * h.x - 0.46813 * h.y, z + 1.8556 * h.x) + dither(), 1.0);
}`;

const up = (n) => (n + 1) >> 1;

export class Filter {
  /**
   * @param {import('../photo/gl.js').Gpu} g
   * @param {number} w picture size @param {number} h
   */
  constructor(g, w, h, opt = {}) {
    this.g = g;
    this.w = w;
    this.h = h;
    this.o = { most: 8, mostC: 16, sharp: -0.6, range: [2.5, 4.5], edge: 0.0036, stay: 2e-5, boost: 0.5, limit: 0.05, rest: 0.5, ...opt };
    const list = { splitY: SPLIT_Y, splitC: SPLIT_C, down: DOWN, search4: searchSource(5), search3: searchSource(2), refine: REFINE, drift: DRIFT, diff: DIFF, stats: STATS, pack: PACK, trust: TRUST, count: COUNT, blendY: BLEND_Y, blendC: BLEND_C, show: SHOW };
    this.p = {};
    for (const key in list) this.p[key] = g.compile('video.' + key, list[key]);
    this.fine = Math.max(1, Math.ceil(Math.log2(Math.max(w, h) / 1920)) + 1); // level of the last step: half size, quarter size for 4K
    this.tile = 8 << this.fine;
    this.gridW = Math.ceil(w / this.tile);
    this.gridH = Math.ceil(h / this.tile);
    this.old = null;
    this.n = 0;
    this.sigma = null;
  }

  /** [y, half, quarter, ...] below a full-size luma texture. */
  pyramid(top) {
    const { g, p } = this;
    const list = [top];
    for (let l = 1; l <= this.fine + 3; l++) {
      const t = g.texture(up(list[l - 1].w), up(list[l - 1].h), 'r8');
      g.pass(p.down, t, { u_t: list[l - 1] });
      list.push(t);
    }
    return list;
  }

  /** Motion of every tile towards the frame before. Returns a small texture in full-size pixels. */
  motion(now, old) {
    const { g, p, w, h, fine } = this;
    let hint = null;
    const field = (stride) => g.texture(Math.ceil(w / stride), Math.ceil(h / stride), 'rgba16f');
    for (const [level, stride, name] of [[fine + 3, 4, 'search4'], [fine + 2, 4, 'search3']]) {
      const scale = 1 << level;
      const s = stride * scale;
      const f = field(s);
      g.pass(p[name], f, { u_new: now[level], u_old: old[level], u_hint: hint || f0(this), u_scale: scale, u_stride: s, u_hintUv: hint ? [1 / (hint.w * hint.s), 1 / (hint.h * hint.s)] : [0, 0], u_known: hint ? 1 : 0, u_stay: this.o.stay });
      g.free(hint);
      hint = Object.assign(f, { s });
    }
    const f = field(this.tile);
    const noise = this.sigma ? this.sigma[3][0] : 0.01;
    g.pass(p.refine, f, { u_new: now[fine], u_old: old[fine], u_hint: hint, u_scale: 1 << fine, u_stride: this.tile, u_hintUv: [1 / (hint.w * hint.s), 1 / (hint.h * hint.s)], u_hintStep: [1 / hint.w, 1 / hint.h], u_calm: 1e-3 + 24 * noise * noise, u_soft: 9 * noise * noise + 4e-4 });
    g.free(hint);
    return f;
  }

  /**
   * Take the next frame.
   * @returns {{y: Tex, c: Tex, flow: Tex | null, stats: Tex | null}} the cleaned frame; flow and stats are small rgba8 textures to read
   */
  push(source) {
    const { g, p, w, h, o } = this;
    const size = [w, h];
    const src = g.upload(source, w, h);
    const y0 = g.texture(w, h, 'r8');
    const c0 = g.texture(up(w), up(h), 'rgba8');
    g.pass(p.splitY, y0, { u_src: src });
    g.pass(p.splitC, c0, { u_src: src, u_size: size });
    const old = this.old;
    this.n++;
    if (!old) {
      // nothing to compare with: the frame is its own clean version
      const count = g.texture(up(w), up(h), 'r8');
      g.pass(p.count, count, { u_trust: count0(this), u_count: count0(this), u_flow: f0(this), u_size: size, u_flowUv: [0, 0], u_most: 1, u_first: 1 });
      this.old = { y: this.pyramid(y0), c: c0, count };
      return { y: y0, c: c0, flow: null, stats: null };
    }
    const now = this.pyramid(y0);
    const flow = this.motion(now, old.y);
    const at = { u_flow: flow, u_size: size, u_flowUv: [1 / (flow.w * this.tile), 1 / (flow.h * this.tile)] };
    const drift = g.texture(4, 4, 'rgba16f');
    g.pass(p.drift, drift, { ...at, u_new: now[1], u_old: old.y[1] });
    const diff = g.texture(up(w), up(h), 'rgba8');
    g.pass(p.diff, diff, { ...at, u_new: now[1], u_old: old.y[1], u_newC: c0, u_oldC: old.c, u_drift: drift });
    const wide = g.texture(up(diff.w), up(diff.h), 'rgba8');
    g.pass(p.down, wide, { u_t: diff });
    const stats = g.texture(this.gridW, this.gridH, 'rgba8', true);
    g.pass(p.stats, stats, { u_diff: diff, u_wide: wide, u_cell: this.tile / 2 });
    const packed = g.texture(this.gridW, this.gridH, 'rgba8', true);
    g.pass(p.pack, packed, { u_flow: flow, u_unit: this.tile / 16 });
    const trust = g.texture(up(w), up(h), 'r8');
    g.pass(p.trust, trust, { ...at, u_diff: diff, u_wide: wide, u_sigma: (this.sigma || START).flat(), u_range: o.range, u_edge: o.edge });
    const count = g.texture(up(w), up(h), 'r8');
    g.pass(p.count, count, { ...at, u_trust: trust, u_count: old.count, u_most: Math.max(o.most, o.mostC), u_first: 0 });
    const y = g.texture(w, h, 'r8');
    g.pass(p.blendY, y, { ...at, u_new: y0, u_old: old.y[0], u_count: count, u_drift: drift, u_most: o.most, u_sharp: o.sharp, u_seed: this.n % 61 });
    const c = g.texture(up(w), up(h), 'rgba8');
    g.pass(p.blendC, c, { ...at, u_new: c0, u_old: old.c, u_count: count, u_most: o.mostC, u_seed: (this.n + 30) % 61 });
    g.free(...now, c0, flow, drift, diff, wide, trust, ...old.y.slice(1), old.count);
    this.old = { y: this.pyramid(y), c, count };
    return { y, c, flow: packed, stats };
  }

  /**
   * Draw a cleaned frame on the canvas.
   * @param {{y: object, c: object}} frame from push()
   * @param {{a: number, b: number, x: number, y: number}} view from path.js
   * @param {number[]} tone from tone.js
   */
  show(frame, view, tone = PLAIN) {
    const { o, w, h } = this;
    this.g.pass(this.p.show, null, { u_y: frame.y, u_c: frame.c, u_size: [w, h], u_vx: [view.a, -view.b, view.x], u_vy: [view.b, view.a, view.y], u_noise: (this.sigma || START).flat(), u_boost: o.boost, u_limit: o.limit, u_rest: o.rest, u_tone: tone, u_seed: this.n % 61 });
  }

  /** Noise level from the statistics of the last frames. */
  learn(px) {
    const now = noiseLevels(px);
    const a = this.sigma;
    this.sigma = a ? a.map((row, b) => row.map((x, k) => x + 0.15 * (now[b][k] - x))) : now;
  }
}

const PLAIN = [0, 1, 0, 0];
const START = Array.from({ length: BINS }, () => [0.012, 0.008, 0.01, 0]);
/** A texture of zeros where a shader wants one that does not exist yet. */
const f0 = (f) => (f.zero = f.zero || f.g.texture(1, 1, 'rgba16f'));
const count0 = (f) => (f.none = f.none || f.g.texture(1, 1, 'r8'));

/**
 * Noise per brightness step from the tile statistics of one frame.
 * @returns {number[][]} [fine, coarse, colour, 0] for every step, as mean deviations
 */
export function noiseLevels(px) {
  const lists = Array.from({ length: BINS }, () => [[], [], []]);
  for (let i = 0; i < px.length; i += 4) {
    const l = px[i + 3];
    if (l < 3 || l > 250) continue; // clipped areas have no noise to measure
    for (let c = 0; c < 3; c++) lists[(l * BINS) >> 8][c].push(px[i + c]);
  }
  const floor = [0.0015, 0.0008, 0.001];
  const out = lists.map((step) => step.map((v, c) => {
    if (v.length < 24) return NaN;
    v.sort((a, b) => a - b);
    const m = v[Math.floor(v.length * 0.3)] / 255; // tiles with motion are at the other end
    return Math.max(floor[c], ((m * m) / 8) * 1.08); // undo the encoding
  }));
  // Most of a step passing by faster than the search reaches is motion, not noise: kept below what the trust test can tell apart.
  for (let c = 0; c < 3; c++) {
    const seen = out.map((row) => row[c]).filter(Number.isFinite).sort((a, b) => a - b);
    const top = Math.min(0.027, Math.max(0.012, 2 * (seen[seen.length >> 1] || 0)));
    for (const row of out) if (row[c] > top) row[c] = top;
  }
  for (let c = 0; c < 3; c++) {
    const known = out.map((row, i) => [i, row[c]]).filter((x) => Number.isFinite(x[1]));
    // brightness steps that do not occur borrow from the nearest one that does
    out.forEach((row, i) => { if (!Number.isFinite(row[c])) row[c] = known.length ? known.reduce((a, x) => (Math.abs(x[0] - i) < Math.abs(a[0] - i) ? x : a))[1] : START[0][c]; });
  }
  out.forEach((row) => (row[3] = 0));
  return out;
}

/** The motion of the tiles as the filter packed it, for path.js. Tiles at the edge are left out: half of them is not there. */
export function unpackTiles(px, f) {
  const { gridW, gridH, tile, w, h } = f;
  const n = gridW * gridH;
  const t = { n, x: new Float32Array(n), y: new Float32Array(n), dx: new Float32Array(n), dy: new Float32Array(n), w: new Float32Array(n) };
  const unit = tile / 16 / 16;
  for (let j = 0, i = 0; j < gridH; j++) {
    for (let k = 0; k < gridW; k++, i++) {
      const p = i * 4;
      t.x[i] = (k + 0.5) * tile - w / 2;
      t.y[i] = (j + 0.5) * tile - h / 2;
      t.dx[i] = (px[p] + 256 * (px[p + 2] >> 4) - 2048) * unit;
      t.dy[i] = (px[p + 1] + 256 * (px[p + 2] & 15) - 2048) * unit;
      t.w[i] = j && k && (j + 1) * tile < h && (k + 1) * tile < w ? px[p + 3] / 255 : 0;
    }
  }
  return t;
}
