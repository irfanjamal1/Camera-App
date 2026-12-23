// Subject sharp, background out of focus, for every frame of the live picture, drawn by the graphics processor
// straight into the visible canvas. The page only hands over the frame: it never waits for the result.
//
//   camera -> picture in canvas size -> small copy -> [mask source] -> outline -> steadied
//                    |                                                    |
//                    |       how far the subject has moved since  --------+
//                    |                                                    v
//                    +--> background without the subject, blurred     matte: the outline drawn anew along the
//                    |                 |                              edges of the picture as it is now
//                    +-----------------+--------> canvas <----------------+

import { Gpu } from '../photo/gl.js';
import { makeCanvas, freeCanvas, clamp } from '../util.js';
import { Settle } from './settle.js';

const FULL_MS = 280; // the background goes out of focus this fast, instead of from one frame to the next
const MATTE = 640; // long side of the refined outline
const TINY = 64; // the subject's movement is measured on a picture this small ...
const REACH = 6; // ... within this many of its pixels, a tenth of the picture

/** Average over the area one target pixel covers. */
const SCALE = `
uniform sampler2D u_t;
uniform vec4 u_crop;
uniform vec2 u_size;
uniform int u_n;
out vec4 o;
void main() {
  vec3 sum = vec3(0.0);
  vec2 at = floor(gl_FragCoord.xy);
  for (int y = 0; y < u_n; y++)
    for (int x = 0; x < u_n; x++)
      sum += texture(u_t, u_crop.xy + (at + (vec2(x, y) + 0.5) / float(u_n)) / u_size * u_crop.zw).rgb;
  o = vec4(sum / float(u_n * u_n), 1.0);
}`;

/** Brightness and outline together, very small: what the movement is measured on. */
const TINY_PAIR = `
uniform sampler2D u_t, u_mask;
uniform vec2 u_size;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size, d = 0.25 / u_size;
  vec3 c = texture(u_t, uv + d).rgb + texture(u_t, uv - d).rgb + texture(u_t, uv + vec2(d.x, -d.y)).rgb + texture(u_t, uv + vec2(-d.x, d.y)).rgb;
  o = vec4(dot(c, vec3(0.075, 0.147, 0.028)), texture(u_mask, uv).r, 0.0, 1.0);
}`;

/** One pixel per tried shift: how badly the subject's surroundings match when moved by that much. */
const MATCH = `
uniform sampler2D u_then, u_now;
uniform float u_reach;
out vec4 o;
void main() {
  ivec2 size = textureSize(u_then, 0);
  ivec2 shift = ivec2(gl_FragCoord.xy) - int(u_reach);
  float sum = 0.0, weight = 1e-3;
  for (int y = 1; y < size.y; y += 2)
    for (int x = 1; x < size.x; x += 2) {
      vec2 a = texelFetch(u_then, ivec2(x, y), 0).rg;
      ivec2 q = ivec2(x, y) + shift;
      if (a.g < 0.3 || q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
      float d = abs(a.r - texelFetch(u_now, q, 0).r);
      sum += a.g * min(d, 0.25);
      weight += a.g;
    }
  o = vec4(sum / weight + 0.0004 * length(vec2(shift)), 0.0, 0.0, 1.0);
}`;

/** The best of these shifts, finer than one pixel. Standing still wins unless moving is clearly better. */
const BEST = `
uniform sampler2D u_t;
out vec4 o;
void main() {
  ivec2 size = textureSize(u_t, 0), mid = size / 2, at = mid;
  float still = texelFetch(u_t, mid, 0).r, low = still;
  for (int y = 0; y < size.y; y++)
    for (int x = 0; x < size.x; x++) {
      float v = texelFetch(u_t, ivec2(x, y), 0).r;
      if (v < low) { low = v; at = ivec2(x, y); }
    }
  vec2 best = vec2(0.0);
  if (low < still * 0.85 - 0.0008) {
    ivec2 p = clamp(at, ivec2(1), size - 2);
    float c = texelFetch(u_t, p, 0).r;
    float l = texelFetch(u_t, p - ivec2(1, 0), 0).r, r = texelFetch(u_t, p + ivec2(1, 0), 0).r;
    float u = texelFetch(u_t, p - ivec2(0, 1), 0).r, d = texelFetch(u_t, p + ivec2(0, 1), 0).r;
    vec2 fine = vec2(l - r, u - d) * 0.5 / max(vec2(l + r, u + d) - 2.0 * c, vec2(1e-4));
    best = vec2(p - mid) + clamp(fine, -0.5, 0.5);
  }
  o = vec4(best, 0.0, 1.0);
}`;

/**
 * The outline comes from a slightly older and much smaller picture. Every point asks the points around it in that
 * picture, and those that had its colour decide: so the edge follows the picture as it is now.
 */
const REFINE = `
uniform sampler2D u_now, u_then, u_mask, u_shift;
uniform vec2 u_size, u_grid;
uniform float u_tiny;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  vec3 c = texture(u_now, uv).rgb;
  vec2 p = (uv - texelFetch(u_shift, ivec2(0), 0).rg / u_tiny) * u_grid;
  vec2 near = floor(p) + 0.5;
  float sum = 0.0, weight = 0.0;
  for (int y = -2; y <= 2; y++)
    for (int x = -2; x <= 2; x++) {
      vec2 q = near + vec2(x, y);
      vec2 d = q - p;
      vec3 e = texture(u_then, q / u_grid).rgb - c;
      float w = exp(-dot(d, d) * 0.28) * (exp(-dot(e, e) * 55.0) + 0.004);
      sum += w * texture(u_mask, q / u_grid).r;
      weight += w;
    }
  o = vec4(sum / weight, 0.0, 0.0, 1.0);
}`;

/** The picture without the subject, in roughly linear light: colour times weight, and the weight. */
const BEHIND = `
uniform sampler2D u_t, u_matte;
uniform vec2 u_size, u_rim;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  vec3 c = texture(u_t, uv).rgb;
  float m = texture(u_matte, uv).r;
  // The rim around the subject still carries its colours, so it is left out as well.
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.785398;
    m = max(m, texture(u_matte, uv + vec2(cos(a), sin(a)) * u_rim).r);
  }
  float w = 1.0 - smoothstep(0.08, 0.45, m) * 0.998;
  o = vec4(c * c * w, w);
}`;

const HALF = `
uniform sampler2D u_t;
uniform vec2 u_size;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size, d = 0.25 / u_size;
  o = 0.25 * (texture(u_t, uv + d) + texture(u_t, uv - d) + texture(u_t, uv + vec2(d.x, -d.y)) + texture(u_t, uv + vec2(-d.x, d.y)));
}`;

/** Gaussian in one direction. */
const BLUR = `
uniform sampler2D u_t;
uniform vec2 u_size, u_dir;
uniform float u_sigma;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  float k = 0.5 / (u_sigma * u_sigma), weight = 1.0;
  vec4 sum = texture(u_t, uv);
  for (int i = 1; i <= 15; i++) {
    float x = float(i);
    if (x > u_sigma * 2.8) break;
    float w = exp(-x * x * k);
    sum += w * (texture(u_t, uv + x * u_dir) + texture(u_t, uv - x * u_dir));
    weight += 2.0 * w;
  }
  o = sum / weight;
}`;

const SHOW = `
uniform sampler2D u_t, u_matte, u_blur;
uniform vec2 u_size;
uniform float u_mirror, u_tone, u_mix;
out vec4 o;
void main() {
  vec2 uv = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y) / u_size;
  if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
  vec3 c = texture(u_t, uv).rgb;
  if (u_mix > 0.0) {
    vec4 b = texture(u_blur, uv);
    float a = smoothstep(0.3, 0.72, texture(u_matte, uv).r);
    c = mix(mix(c, sqrt(b.rgb / max(b.a, 1e-4)), u_mix), c, a);
  }
  if (u_tone != 1.0) c = pow(c, vec3(u_tone));
  // A soft background has fewer steps than the screen shows: break them up, or they turn into bands.
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  o = vec4(c + grain / 255.0, 1.0);
}`;

export class Compositor {
  /** @param {HTMLCanvasElement} canvas throws where WebGL2 or half-float targets are missing */
  constructor(canvas) {
    this.canvas = canvas;
    this.settle = new Settle();
    this.gone = false;
    this._build();
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); // otherwise it never comes back
      this.gone = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      try {
        this._build();
        this.gone = false;
      } catch {
        /* stays lost; the view starts over with another canvas */
      }
    });
  }

  /** The system has taken the graphics context away (iOS does that to apps in the background). */
  get lost() {
    return this.gone || this.g.lost;
  }

  _build() {
    const g = (this.g = new Gpu(this.canvas));
    const shaders = { scale: SCALE, pair: TINY_PAIR, match: MATCH, best: BEST, refine: REFINE, behind: BEHIND, half: HALF, blur: BLUR, show: SHOW };
    this.p = {};
    for (const k in shaders) this.p[k] = g.compile('live ' + k, shaders[k]);
    this.reader = g.gl.createFramebuffer();
    this._forget();
  }

  _forget() {
    this.then = null; // small picture and outline that belong together
    this.mask = null;
    this.asked = null; // small picture whose outline is being looked for
    this.pack = null; // buffer that small picture is copied into
    this.fence = null;
    this.tail = null;
    this.base = null;
    this.small = null; // the frame in the size of the mask source
    this.show = null;
    this.shown = 0;
    this.depth = 0; // 0 = everything sharp, 1 = background fully out of focus
  }

  /** Every shader is compiled; the page stays free meanwhile. */
  ready() {
    return this.g.ready();
  }

  get active() {
    return this.settle.active;
  }

  /** The graphics processor has not finished the last frame: drawing another one would only make it later. */
  get behind() {
    const { gl } = this.g;
    if (!this.tail) return false;
    const s = gl.clientWaitSync(this.tail, 0, 0);
    if (s === gl.TIMEOUT_EXPIRED) return true;
    gl.deleteSync(this.tail);
    this.tail = null;
    return false;
  }

  /**
   * Draw the current camera frame.
   * @param {HTMLVideoElement} video
   * @param {{sx: number, sy: number, sw: number, sh: number}} crop the part to show, in camera pixels
   * @param {{size: {w: number, h: number}, small: {w: number, h: number}, sigma: number, mirror?: boolean, tone?: number,
   *        now: number}} o size: of the canvas; small: size of the copy for the mask source; sigma: blur in canvas pixels
   */
  render(video, crop, o) {
    const { g, p } = this;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const { w: W, h: H } = o.size;
    if (this.base && (this.base.w !== W || this.base.h !== H)) this.release();
    g.resize(W, H); // only now: release() gives the canvas back as well
    const cam = g.upload(video, vw, vh);
    if (!this.base) this.base = g.texture(W, H, 'rgba8');
    g.pass(p.scale, this.base, {
      u_t: cam,
      u_crop: [crop.sx / vw, crop.sy / vh, crop.sw / vw, crop.sh / vh],
      u_size: [W, H],
      u_n: taps(Math.max(crop.sw / W, crop.sh / H)),
    });
    g.free(this.small);
    const small = (this.small = g.texture(o.small.w, o.small.h, 'rgba8'));
    g.pass(p.scale, small, { u_t: this.base, u_crop: [0, 0, 1, 1], u_size: [small.w, small.h], u_n: taps(Math.max(W / small.w, H / small.h)) });
    const on = this.settle.active && this.mask ? 1 : 0;
    const step = this.shown ? Math.min(100, o.now - this.shown) / FULL_MS : 0;
    this.shown = o.now;
    this.depth = Math.max(0, Math.min(1, this.depth + (on ? step : -step)));
    this.show = { u_size: [W, H], u_mirror: o.mirror ? 1 : 0, u_tone: o.tone || 1, u_mix: 0, u_t: this.base, u_matte: this.base, u_blur: this.base };
    if (this.depth > 0 && this.mask) this._soften(W, H, o.sigma * this.depth * (2 - this.depth));
    g.pass(p.show, null, this.show);
    g.gl.deleteSync(this.tail);
    this.tail = g.gl.fenceSync(g.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    g.gl.flush();
  }

  _soften(W, H, sigma) {
    const { g, p, base, small, then, mask } = this;
    // 1. How far has the subject moved since the outline was asked for?
    const tiny = [TINY, TINY];
    const was = g.texture(TINY, TINY, 'rg16f', true);
    const is = g.texture(TINY, TINY, 'rg16f', true);
    g.pass(p.pair, was, { u_t: then, u_mask: mask, u_size: tiny });
    g.pass(p.pair, is, { u_t: small, u_mask: mask, u_size: tiny });
    const tries = g.texture(REACH * 2 + 1, REACH * 2 + 1, 'r16f', true);
    g.pass(p.match, tries, { u_then: was, u_now: is, u_reach: REACH });
    const shift = g.texture(1, 1, 'rg16f', true);
    g.pass(p.best, shift, { u_t: tries });
    // 2. The outline along the edges of this frame.
    const k = Math.min(1, MATTE / Math.max(W, H));
    const matte = g.texture(W * k, H * k, 'r8');
    g.pass(p.refine, matte, { u_now: base, u_then: then, u_mask: mask, u_shift: shift, u_size: [matte.w, matte.h], u_grid: [then.w, then.h], u_tiny: TINY });
    // 3. Everything behind the subject, blurred. Halved until a short filter reaches far enough.
    const rim = Math.max(W, H) * 0.007;
    let at = g.texture(W / 2, H / 2, 'rgba16f');
    let left = sigma / 2;
    g.pass(p.behind, at, { u_t: base, u_matte: matte, u_size: [at.w, at.h], u_rim: [rim / W, rim / H] });
    const used = [was, is, tries, shift, matte, at];
    while (left > 5 && Math.min(at.w, at.h) > 24) {
      const next = g.texture(at.w / 2, at.h / 2, 'rgba16f');
      g.pass(p.half, next, { u_t: at, u_size: [next.w, next.h] });
      used.push(next);
      at = next;
      left /= 2;
    }
    if (left > 0.3) {
      const side = g.texture(at.w, at.h, 'rgba16f');
      const both = g.texture(at.w, at.h, 'rgba16f');
      g.pass(p.blur, side, { u_t: at, u_size: [at.w, at.h], u_dir: [1 / at.w, 0], u_sigma: left });
      g.pass(p.blur, both, { u_t: side, u_size: [at.w, at.h], u_dir: [0, 1 / at.h], u_sigma: left });
      used.push(side, both);
      at = both;
    }
    Object.assign(this.show, { u_matte: matte, u_blur: at, u_mix: Math.min(1, sigma / 2) });
    g.free(...used); // they keep their contents until the next frame is drawn
  }

  /** The same picture again, for a copy: what is on the canvas may only be read right after drawing. */
  redraw() {
    if (this.show && this.base) this.g.pass(this.p.show, null, this.show);
  }

  /**
   * Start fetching the small copy of the frame just drawn, for the mask source. take() returns it when it has arrived.
   * @returns {boolean} false while the last one is still being worked on
   */
  ask() {
    if (this.asked || !this.small) return false;
    const { gl } = this.g;
    const { t, w, h } = (this.asked = this.small);
    this.small = null; // the next frame makes a new one
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.reader);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    this.pack = gl.createBuffer(); // a new one each time: browsers prepare the first reading of a buffer only
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pack);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return true;
  }

  /** The small copy, or null as long as the graphics processor is not done with it. Never waits. */
  take(memory) {
    const { gl } = this.g;
    if (!this.fence) return null;
    const s = gl.clientWaitSync(this.fence, 0, 0);
    if (s === gl.TIMEOUT_EXPIRED) return null;
    gl.deleteSync(this.fence);
    this.fence = null;
    if (s === gl.WAIT_FAILED) throw new Error('graphics context lost');
    const n = this.asked.w * this.asked.h * 4;
    const out = memory && memory.length === n ? memory : new Uint8Array(n);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pack);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(this.pack);
    this.pack = null;
    return out;
  }

  /** The outline of the picture asked for has arrived (null: it could not be found, the old one stays). */
  answer(found) {
    const { g } = this;
    const small = this.asked;
    this.asked = null;
    if (!small) return; // the canvas changed its size meanwhile
    if (!found) return g.free(small);
    const steady = this.settle.add(found.mask, found.w, found.enough);
    const mask = g.texture(found.w, found.h, 'r8');
    g.data(mask, steady);
    g.free(this.then, this.mask);
    this.then = small;
    this.mask = mask;
  }

  /** A new scene: nothing known about the subject yet. */
  forget() {
    this.settle.reset();
    this.g.free(this.then, this.mask);
    this.then = this.mask = null;
    this.depth = 0;
  }

  /** Nothing is drawn for a while: give back the camera frame, by far the largest texture, and what is spare. */
  rest() {
    if (this.lost) return;
    this.g.trim();
    this.g.dropInput();
    this.show = null; // it named some of them
  }

  /** Give all picture memory back. The compiled shaders stay for the next time. */
  release() {
    this.settle.reset();
    if (!this.lost) {
      const { gl } = this.g;
      gl.deleteSync(this.fence);
      gl.deleteSync(this.tail);
      gl.deleteBuffer(this.pack);
      this.g.reset();
    }
    this._forget();
  }
}

/** Reads per direction so that nothing between two of them is missed (each covers two pixels). */
const taps = (shrink) => Math.max(1, Math.min(4, Math.ceil(shrink / 2 - 0.1)));

const LOOK = 128;
const CELLS = 16;

/** The visible part of the frame as the page draws it, small. */
export function look(video, crop) {
  const c = makeCanvas(LOOK, LOOK);
  const x = c.getContext('2d', { alpha: false, willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, LOOK, LOOK);
  const { data } = x.getImageData(0, 0, LOOK, LOOK);
  freeCanvas(c);
  return data;
}

/** Mean brightness (0..1) of 16 x 16 parts: how finely either picture was scaled down does not matter then. */
function cells(px, w, h) {
  const sum = new Float32Array(CELLS * CELLS);
  const count = new Float32Array(CELLS * CELLS);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const k = Math.floor((y * CELLS) / h) * CELLS + Math.floor((x * CELLS) / w);
      sum[k] += (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
      count[k]++;
    }
  }
  return sum.map((v, k) => v / count[k]);
}

/**
 * @param {Uint8Array} px w x h pixels
 * @param {Uint8ClampedArray} seen the same picture, n x n pixels
 * @returns {{off: number, tone: number}} off: mean difference (0..1) once the tone is evened out; tone: the exponent for that
 */
export function compare(px, w, h, seen, n = LOOK) {
  const ours = cells(px, w, h);
  const theirs = cells(seen, n, n);
  let xy = 0;
  let xx = 0;
  ours.forEach((v, k) => {
    if (v < 0.06 || v > 0.94 || theirs[k] < 0.06 || theirs[k] > 0.94) return;
    xy += Math.log(v) * Math.log(theirs[k]);
    xx += Math.log(v) ** 2;
  });
  let tone = xx > 1 ? clamp(xy / xx, 0.7, 1.4) : 1;
  if (Math.abs(tone - 1) < 0.03) tone = 1;
  return { off: ours.reduce((sum, v, k) => sum + Math.abs(v ** tone - theirs[k]), 0) / ours.length, tone };
}
