// The look of a fast lens, on the graphics processor: refines the outline with the photo itself, blurs what is behind
// the subject in round discs and puts the sharp subject back on top, at full size.
//
// - The outline is refined with a guided filter (He et al., the "fast" form): how the edge depends on the photo's
//   colours is worked out in small, then applied to every full-size pixel. That is where single hairs come from.
// - The blur works in linear light with highlights opened up first, so bright points become bright discs as in a real
//   lens, while even areas keep their brightness exactly.
// - Only background pixels take part in the blur, so the subject leaves no halo.

const WORK = 1008; // long side of the working picture: a quarter of a 12 MP photo
const REACH = 6; // samples to each side in the guided filter
const SAMPLES = 180; // per blurred pixel

/** Size of the blur disc (radius, share of the photo's long side) for the depth setting 1..10. */
export const discRadius = (strength) => 0.008 + 0.0042 * Math.min(10, Math.max(1, strength));

const LIGHT = `
const float OPEN = 0.9;
vec3 light(vec3 c) { c = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); return c / (1.0 - OPEN * c); }
vec3 shown(vec3 l) { l = max(l, 0.0); l = l / (1.0 + OPEN * l); return mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); }
`;

/** From the filter's result (a colour weight and an offset) and a pixel to how much of the subject is in it. */
const COVER = `
float cover(vec4 k, vec3 c) { return smoothstep(0.08, 0.92, dot(k.rgb, c - 0.5) + k.a); }
`;

const PROGRAMS = {
  /** The same picture in another size (down to a quarter without gaps). */
  scale: `
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy / u_size, d = 0.25 / u_size, e = vec2(d.x, -d.y);
  o = 0.25 * (textureLod(u_t, p - d, 0.0) + textureLod(u_t, p + d, 0.0) + textureLod(u_t, p - e, 0.0) + textureLod(u_t, p + e, 0.0));
}`,
  /** The small photo with the outline in the fourth channel. */
  join: `
uniform sampler2D u_photo, u_mask; uniform vec2 u_size;
out vec4 o;
void main() { vec2 p = gl_FragCoord.xy / u_size; o = vec4(texelFetch(u_photo, ivec2(gl_FragCoord.xy), 0).rgb, textureLod(u_mask, p, 0.0).r); }`,
  /** Guided filter, first half: the outline around each pixel as a linear function of colour. All sums in full floats. */
  solve: `
uniform sampler2D u_t; uniform vec2 u_size; uniform float u_step, u_eps;
out vec4 o;
void main() {
  vec2 px = 1.0 / u_size, p = gl_FragCoord.xy * px;
  vec3 mean = vec3(0.0), with = vec3(0.0), r = vec3(0.0), s = vec3(0.0); float m = 0.0;
  for (int y = -${REACH}; y <= ${REACH}; y++) for (int x = -${REACH}; x <= ${REACH}; x++) {
    vec4 v = textureLod(u_t, p + vec2(x, y) * u_step * px, 0.0); v.rgb -= 0.5;
    mean += v.rgb; m += v.a; with += v.rgb * v.a;
    r += v.r * v.rgb; s += vec3(v.g * v.g, v.g * v.b, v.b * v.b);
  }
  const float n = 1.0 / float(${(2 * REACH + 1) ** 2});
  mean *= n; m *= n;
  with = with * n - mean * m;
  r = r * n - mean.r * mean + vec3(u_eps, 0.0, 0.0); // rr rg rb
  s = s * n - vec3(mean.g * mean.g, mean.g * mean.b, mean.b * mean.b) + vec3(u_eps, 0.0, u_eps); // gg gb bb
  vec3 a = vec3(s.x * s.z - s.y * s.y, r.z * s.y - r.y * s.z, r.y * s.y - r.z * s.x); // the inverse, by cofactors
  vec3 b = vec3(a.y, r.x * s.z - r.z * r.z, r.y * r.z - r.x * s.y);
  vec3 c = vec3(a.z, b.z, r.x * s.x - r.y * r.y);
  vec3 k = vec3(dot(a, with), dot(b, with), dot(c, with)) / dot(r, a);
  o = vec4(k, m - dot(k, mean));
}`,
  /** Guided filter, second half: the mean of those functions, one direction at a time. */
  mean: `
uniform sampler2D u_t; uniform vec2 u_dir;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy / vec2(textureSize(u_t, 0)); vec4 s = vec4(0.0);
  for (int i = -${REACH}; i <= ${REACH}; i++) s += textureLod(u_t, p + float(i) * u_dir, 0.0);
  o = s / float(${2 * REACH + 1});
}`,
  /** The background alone, in light, weighted by how surely it is background. A margin around the subject is left out. */
  back: LIGHT + COVER + `
uniform sampler2D u_photo, u_small, u_edge; uniform vec2 u_size;
out vec4 o;
void main() {
  vec2 px = 1.0 / u_size, p = gl_FragCoord.xy * px; float a = 0.0;
  for (int i = 0; i < 9; i++) { vec2 q = p + vec2(i % 3 - 1, i / 3 - 1) * 2.0 * px; a = max(a, cover(textureLod(u_edge, q, 0.0), textureLod(u_small, q, 0.0).rgb)); }
  float w = 1.0 - smoothstep(0.02, 0.3, a); vec3 s = vec3(0.0);
  if (w > 0.0) for (int i = 0; i < 16; i++) s += light(textureLod(u_photo, p + (vec2(i % 4, i / 4) - 1.5) * 0.25 * px, 0.0).rgb);
  o = vec4(s * w / 16.0, w);
}`,
  /** Every background pixel spread over a round disc (seen from the other side: the mean over a disc). */
  disc: `
uniform sampler2D u_t; uniform vec2 u_px; uniform float u_radius;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * u_px, d = vec2(1.0, 0.0); vec4 s = vec4(0.0);
  const mat2 TURN = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888); // the golden angle: even cover, no rings
  for (int i = 0; i < ${SAMPLES}; i++) { s += textureLod(u_t, p + d * sqrt((float(i) + 0.5) / ${SAMPLES}.0) * u_radius * u_px, 0.0); d = TURN * d; }
  o = vec4(s.rgb / max(s.a, 1e-3), s.a / ${SAMPLES}.0);
}`,
  /** Sharp subject over blurred background, at full size. The canvas counts its rows from the bottom. */
  put: LIGHT + COVER + `
uniform sampler2D u_photo, u_edge, u_blur; uniform vec2 u_size; uniform float u_on;
out vec4 o;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
/** Smooth enlargement (cubic B-spline in four reads): no squares in the blur. */
vec4 soft(sampler2D t, vec2 p) {
  vec2 n = vec2(textureSize(t, 0)), x = p * n - 0.5, i = floor(x), f = x - i, g = 1.0 - f;
  vec2 a = g * g * g / 6.0, b = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, c = (4.0 - 6.0 * g * g + 3.0 * g * g * g) / 6.0, l = a + b, h = 1.0 - l;
  vec2 u = (i - 0.5 + b / l) / n, v = (i + 1.5 + (1.0 - l - c) / h) / n;
  return (textureLod(t, u, 0.0) * l.x + textureLod(t, vec2(v.x, u.y), 0.0) * h.x) * l.y + (textureLod(t, vec2(u.x, v.y), 0.0) * l.x + textureLod(t, v, 0.0) * h.x) * h.y;
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y);
  vec3 c = texelFetch(u_photo, at, 0).rgb;
  if (u_on > 0.5) {
    vec2 p = (vec2(at) + 0.5) / u_size;
    vec4 b = soft(u_blur, p);
    float a = max(cover(textureLod(u_edge, p, 0.0), c), 1.0 - smoothstep(0.0, 0.01, b.a)); // no background near: leave it
    // Grain of half a step at most: without it an even sky shows bands, and with more the background is not smooth.
    if (a < 0.996) c = shown(mix(b.rgb, light(c), a)) + (1.0 - a) * (hash(gl_FragCoord.xy) + hash(gl_FragCoord.yx + 17.0) - 1.0) / 510.0;
  }
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`,
};

/** Start compiling. @param {import('../photo/gl.js').Gpu} g */
export function compileLens(g) {
  const p = {};
  for (const name in PROGRAMS) p[name] = g.compile('lens ' + name, PROGRAMS[name]);
  return p;
}

export class Lens {
  /** @param {import('../photo/gl.js').Gpu} g  @param {ImageBitmap} picture is closed as soon as it has been read */
  constructor(g, picture) {
    this.g = g;
    this.p = compileLens(g);
    const w = (this.w = picture.width);
    const h = (this.h = picture.height);
    try {
      this.photo = g.upload(picture, w, h);
    } finally {
      picture.close();
    }
    const k = Math.min(1, WORK / Math.max(w, h));
    this.small = g.texture(w * k, h * k, 'rgba8');
    this.scale(this.photo, this.small);
  }

  /** Copy a texture into another one of any size. */
  scale(from, to) {
    this.g.pass(this.p.scale, to, { u_t: from, u_size: [to.w, to.h] });
  }

  /**
   * Prepare the picture with a blurred background for show().
   * @param {{mask: Uint8Array, w: number, h: number, coarse?: boolean}} subject  @param {number} strength 1..10
   */
  blur(subject, strength) {
    const { g, p, small } = this;
    const { w, h } = small;
    const px = [1 / w, 1 / h];
    const make = () => g.texture(w, h, 'rgba16f');
    const mask = g.texture(subject.w, subject.h, 'r8');
    g.data(mask, subject.mask);
    const joint = g.texture(w, h, 'rgba8');
    g.pass(p.join, joint, { u_photo: small, u_mask: mask, u_size: [w, h] });
    // How far an edge may move to meet the one in the photo: about one pixel of the outline and a bit.
    const step = (subject.coarse ? 2 : 1) * Math.max(0.5, Math.max(w, h) / WORK);
    let edge = make();
    let other = make();
    g.pass(p.solve, edge, { u_t: joint, u_size: [w, h], u_step: step, u_eps: subject.coarse ? 1.5e-3 : 2e-4 });
    g.pass(p.mean, other, { u_t: edge, u_dir: [step * px[0], 0] });
    g.pass(p.mean, edge, { u_t: other, u_dir: [0, step * px[1]] });
    g.pass(p.back, other, { u_photo: this.photo, u_small: small, u_edge: edge, u_size: [w, h] });
    // The samples of a large disc lie far apart, so they read from a smaller copy: nothing is skipped.
    const radius = discRadius(strength) * Math.max(w, h);
    let from = other;
    for (let gap = radius * Math.sqrt(Math.PI / SAMPLES); gap > 2; gap /= 2) {
      const half = g.texture(from.w / 2, from.h / 2, 'rgba16f');
      this.scale(from, half);
      if (from !== other) g.free(from);
      from = half;
    }
    const blurred = make();
    g.pass(p.disc, blurred, { u_t: from, u_px: px, u_radius: radius });
    g.free(mask, joint, other);
    if (from !== other) g.free(from);
    this.edge = edge;
    this.blurred = blurred;
  }

  /**
   * Draw the result (or the picture as it is) on the canvas. It has to be read before the current task ends. What it
   * was made of is given back first: writing the file takes several times the memory of the picture.
   */
  show() {
    const { g, w, h, small } = this;
    g.resize(w, h);
    g.pass(this.p.put, null, { u_photo: this.photo, u_edge: this.edge || small, u_blur: this.blurred || small, u_size: [w, h], u_on: this.blurred ? 1 : 0 });
    g.free(...g.live);
    g.trim();
    g.dropInput();
  }

  /** Give everything back. */
  release() {
    this.g.reset();
  }
}
