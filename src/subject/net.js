// The outline network (MediaPipe "magic touch", Apache-2.0): a small picture and one or more points in, the outline
// of the thing at those points out. It runs in WebGL2 directly, without an inference library.
//
// Every tensor [1, h, w, c] is one RGBA16F texture: ceil(c / 4) tiles of w x h pixels, four channels per pixel. Each
// layer is one draw call. Half floats can be drawn to and filtered on every iPhone; full floats cannot.

import { OP } from './model.js';

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
`;
const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;

// Output pixel -> tile index s and position q inside the tile.
const TILE = `uniform ivec3 so; // tile w, h, tiles per row
#define LOCATE ivec2 p = ivec2(gl_FragCoord.xy); ivec2 t = p / so.xy; ivec2 q = p - t * so.xy; int s = t.y * so.z + t.x;
#define ROW(k, v) texelFetch(K, ivec2(k, s), 0) * v.x + texelFetch(K, ivec2(k + 1, s), 0) * v.y + texelFetch(K, ivec2(k + 2, s), 0) * v.z + texelFetch(K, ivec2(k + 3, s), 0) * v.w
`;

const SHADERS = {
  // Pointwise convolution. The input may be a concatenation of A (same size) and B (half the size, scaled up).
  point: TILE + `uniform sampler2D A, B, K; uniform ivec4 sa, sb; uniform vec2 lim; out vec4 o;
void main() { LOCATE
  vec4 r = texelFetch(K, ivec2(0, s), 0);
  int k = 1; ivec2 c = ivec2(0);
  for (int i = 0; i < sa.w; i++) {
    vec4 v = texelFetch(A, c * sa.xy + q, 0);
    r += ROW(k, v);
    k += 4; c.x++; if (c.x == sa.z) c = ivec2(0, c.y + 1);
  }
  if (sb.w > 0) {
    vec2 f = clamp((vec2(q) + 0.5) * 0.5, vec2(0.5), vec2(sb.xy) - 0.5), n = 1.0 / vec2(textureSize(B, 0)); c = ivec2(0);
    for (int i = 0; i < sb.w; i++) {
      vec4 v = textureLod(B, (vec2(c * sb.xy) + f) * n, 0.0);
      r += ROW(k, v);
      k += 4; c.x++; if (c.x == sb.z) c = ivec2(0, c.y + 1);
    }
  }
  o = clamp(r, lim.x, lim.y); }`,
  // Depthwise convolution: kn = kernel size, stride, padding before.
  depth: TILE + `uniform sampler2D A, K; uniform ivec4 sa; uniform ivec3 kn; uniform vec2 lim; out vec4 o;
void main() { LOCATE
  ivec2 b = ivec2(s % sa.z, s / sa.z) * sa.xy, c0 = q * kn.y - kn.z; vec4 r = texelFetch(K, ivec2(0, s), 0); int k = 1;
  for (int y = 0; y < kn.x; y++) for (int x = 0; x < kn.x; x++, k++) {
    ivec2 c = c0 + ivec2(x, y);
    if (c.x >= 0 && c.y >= 0 && c.x < sa.x && c.y < sa.y) r += texelFetch(K, ivec2(k, s), 0) * texelFetch(A, b + c, 0);
  }
  o = clamp(r, lim.x, lim.y); }`,
  // First layer: on the picture (rgb) and the map of the points (4th channel).
  first: TILE + `uniform sampler2D A, K; uniform ivec4 sa; uniform ivec3 kn; uniform vec2 lim; uniform vec2 pts[16]; uniform int np; out vec4 o;
float tap(ivec2 c) { for (int i = 0; i < np; i++) { vec2 d = vec2(c) - pts[i]; if (dot(d, d) <= 1.0) return 1.0; } return 0.0; }
void main() { LOCATE
  ivec2 c0 = q * kn.y - kn.z; vec4 r = texelFetch(K, ivec2(0, s), 0); int k = 1;
  for (int y = 0; y < kn.x; y++) for (int x = 0; x < kn.x; x++, k += 4) {
    ivec2 c = c0 + ivec2(x, y);
    if (c.x >= 0 && c.y >= 0 && c.x < sa.x && c.y < sa.y) { vec4 v = vec4(texelFetch(A, c, 0).rgb, tap(c)); r += ROW(k, v); }
  }
  o = clamp(r, lim.x, lim.y); }`,
  add: `uniform sampler2D A, B; out vec4 o; void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = texelFetch(A, p, 0) + texelFetch(B, p, 0); }`,
  mean: TILE + `uniform sampler2D A; uniform ivec4 sa; out vec4 o;
void main() { LOCATE ivec2 b = ivec2(s % sa.z, s / sa.z) * sa.xy; vec4 r = vec4(0.0);
  for (int y = 0; y < sa.y; y++) for (int x = 0; x < sa.x; x++) r += texelFetch(A, b + ivec2(x, y), 0);
  o = r / float(sa.x * sa.y); }`,
  gate: TILE + `uniform sampler2D A, B; uniform ivec4 sb; out vec4 o;
void main() { LOCATE o = texelFetch(A, p, 0) / (1.0 + exp(-texelFetch(B, ivec2(s % sb.z, s / sb.z), 0))); }`,
  // Last layer: scale up, 16 channels to 1, sigmoid.
  last: `uniform sampler2D B, K; uniform ivec4 sb; out vec4 o;
void main() {
  vec2 f = clamp(gl_FragCoord.xy * 0.5, vec2(0.5), vec2(sb.xy) - 0.5), n = 1.0 / vec2(textureSize(B, 0)); float r = texelFetch(K, ivec2(0), 0).x; ivec2 c = ivec2(0);
  for (int i = 0; i < sb.w; i++) {
    vec4 v = textureLod(B, (vec2(c * sb.xy) + f) * n, 0.0);
    r += v.x * texelFetch(K, ivec2(1 + i * 4, 0), 0).x + v.y * texelFetch(K, ivec2(2 + i * 4, 0), 0).x + v.z * texelFetch(K, ivec2(3 + i * 4, 0), 0).x + v.w * texelFetch(K, ivec2(4 + i * 4, 0), 0).x;
    c.x++; if (c.x == sb.z) c = ivec2(0, c.y + 1);
  }
  o = vec4(vec3(1.0 / (1.0 + exp(-r))), 1.0); }`,
};

const LIMITS = { 0: [-65000, 65000], 1: [0, 65000], 3: [0, 6] }; // no activation, relu, relu6

export class Net {
  /** @param {WebGL2RenderingContext} gl with half-float targets enabled  @param {ReturnType<import('./model.js').readGraph>} graph */
  constructor(gl, graph) {
    this.gl = gl;
    this.graph = graph;
    this.fbo = gl.createFramebuffer();
    this.weights = new Map(); // shared by all sizes
    this.bytes = 0;
    this.programs = {};
    const vs = this._shader(gl.VERTEX_SHADER, VERTEX);
    for (const [name, source] of Object.entries(SHADERS)) {
      const fs = this._shader(gl.FRAGMENT_SHADER, HEAD + source);
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      this.programs[name] = { p, fs };
    }
    // Asked for only now, so that all of them could be compiled at the same time.
    for (const [name, e] of Object.entries(this.programs)) {
      if (!gl.getProgramParameter(e.p, gl.LINK_STATUS)) throw new Error('network shader ' + name + ': ' + gl.getShaderInfoLog(e.fs) + gl.getProgramInfoLog(e.p));
      e.u = {};
      for (let i = 0, n = gl.getProgramParameter(e.p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const u = gl.getActiveUniform(e.p, i).name.replace('[0]', '');
        e.u[u] = gl.getUniformLocation(e.p, u);
      }
      gl.useProgram(e.p);
      for (const [i, s] of ['A', 'B', 'K'].entries()) if (e.u[s]) gl.uniform1i(e.u[s], i);
    }
  }

  _shader(type, source) {
    const s = this.gl.createShader(type);
    this.gl.shaderSource(s, source);
    this.gl.compileShader(s);
    return s;
  }

  _texture(w, h, half, data, filter) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, half ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    if (!data) {
      // Cleared before anything else touches it, or WebKit fills it with zeros row by row (see photo/gl.js).
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    this.bytes += w * h * (half ? 8 : 4);
    return t;
  }

  /** Weights of a layer: column 0 is the bias, then the kernel; one row per four output channels. */
  _weights(kernel, bias, depthwise, key) {
    if (this.weights.has(key)) return this.weights.get(key);
    const [o, kh, kw, ci] = kernel.shape;
    const cout = depthwise ? ci : o;
    const n = Math.ceil(cout / 4);
    const pad = depthwise ? 1 : Math.ceil(ci / 4) * 4;
    const w = 1 + kh * kw * pad;
    const d = new Uint16Array(w * n * 4);
    const k = kernel.data;
    for (let c = 0; c < cout; c++) {
      const row = (c >> 2) * w * 4 + (c & 3);
      d[row] = bias.data[c];
      if (depthwise) for (let i = 0; i < kh * kw; i++) d[row + (1 + i) * 4] = k[i * ci + c];
      else for (let i = 0; i < kh * kw; i++) for (let j = 0; j < ci; j++) d[row + (1 + i * pad + j) * 4] = k[(c * kh * kw + i) * ci + j];
    }
    const t = this._texture(w, n, true, d, this.gl.NEAREST);
    this.weights.set(key, t);
    return t;
  }

  /**
   * Everything needed to run the network on size x size pixels (a multiple of 32).
   * Put the picture into `photo` (rgba8, first row = top); the outline appears in `result`, 0..1 in every channel.
   */
  plan(size) {
    const gl = this.gl;
    const { tensors: T, ops, input, output } = this.graph;
    const target = () => ({ t: this._texture(size, size, false, null, gl.LINEAR), w: size, h: size });
    const plan = { size, photo: target(), result: target(), steps: [] };
    const spare = [];
    /** A texture for h x w x c values; one whose values are no longer needed is used again. */
    const alloc = (h, w, c) => {
      const n = Math.ceil(c / 4);
      const cols = Math.min(n, Math.max(1, Math.ceil(Math.sqrt((n * h) / w))));
      const tw = cols * w;
      const th = Math.ceil(n / cols) * h;
      const i = spare.findIndex((t) => t.tw === tw && t.th === th);
      const t = i >= 0 ? spare.splice(i, 1)[0].t : this._texture(tw, th, true, null, gl.LINEAR);
      return { t, w, h, c, n, cols, tw, th };
    };
    const val = new Map(); // tensor -> texture, or a resize / concatenation that the next layer does on the fly
    const uses = new Map();
    for (const o of ops) if (o.code !== OP.DEQUANT) for (const i of o.in) uses.set(i, (uses.get(i) || 0) + 1);
    val.set(input, { t: plan.photo.t, w: size, h: size, n: 1, cols: 1 });
    const release = (i) => {
      const v = val.get(i);
      const left = uses.get(i) - 1;
      uses.set(i, left);
      if (left || !v) return;
      if (v.parts) v.parts.forEach(release);
      else if (v.up !== undefined) release(v.up);
      else if (v.tw) spare.push(v);
    };
    const step = (name, out, tex, set) => plan.steps.push({ name, out, tex, set });
    for (const o of ops) {
      const [a, b, c] = o.in;
      const r = o.out[0];
      if (o.code === OP.DEQUANT) {
        T[r].data = T[a].data;
        continue;
      }
      if (o.code === OP.RESIZE) {
        val.set(r, { up: a });
        continue;
      }
      if (o.code === OP.CONCAT) {
        val.set(r, { parts: [a, b] });
        continue;
      }
      if (o.code === OP.LOGISTIC) {
        if (r !== output) val.set(r, { gate: a, parts: [a] }); // the last one is part of the last layer
        continue;
      }
      const A = val.get(a);
      if (o.code === OP.CONV || o.code === OP.DEPTHWISE) {
        const depthwise = o.code === OP.DEPTHWISE;
        const shape = T[b].shape;
        const K = this._weights(T[b], T[c], depthwise, b);
        const lim = LIMITS[o.act];
        const cout = depthwise ? shape[3] : shape[0];
        if (cout === 1) {
          const B = val.get(A.up);
          step('last', { t: plan.result.t, tw: size, th: size, w: size, h: size, cols: 1 }, [null, B.t, K], (u) => gl.uniform4i(u.sb, B.w, B.h, B.cols, B.n));
          continue;
        }
        if (shape[1] === 1 && !depthwise) {
          const p = A.parts ? val.get(A.parts[0]) : A;
          const q = A.parts ? val.get(val.get(A.parts[1]).up) : null;
          const out = alloc(p.h, p.w, cout);
          step('point', out, [p.t, q && q.t, K], (u) => {
            gl.uniform4i(u.sa, p.w, p.h, p.cols, p.n);
            gl.uniform4i(u.sb, q ? q.w : 1, q ? q.h : 1, q ? q.cols : 1, q ? q.n : 0);
            gl.uniform2f(u.lim, lim[0], lim[1]);
          });
          val.set(r, out);
        } else {
          const s = o.stride;
          const h = Math.ceil(A.h / s);
          const w = Math.ceil(A.w / s);
          const pad = Math.max((h - 1) * s + shape[1] - A.h, 0) >> 1;
          const out = alloc(h, w, cout);
          step(a === input ? 'first' : 'depth', out, [A.t, null, K], (u) => {
            gl.uniform4i(u.sa, A.w, A.h, A.cols, A.n);
            gl.uniform3i(u.kn, shape[1], s, pad);
            gl.uniform2f(u.lim, lim[0], lim[1]);
          });
          val.set(r, out);
        }
      } else if (o.code === OP.ADD) {
        const B = val.get(b);
        const out = alloc(A.h, A.w, A.c);
        step('add', out, [A.t, B.t, null], () => {});
        val.set(r, out);
        release(b);
      } else if (o.code === OP.MEAN) {
        const out = alloc(1, 1, A.c);
        step('mean', out, [A.t, null, null], (u) => gl.uniform4i(u.sa, A.w, A.h, A.cols, A.n));
        val.set(r, out);
      } else if (o.code === OP.MUL) {
        const B = val.get(val.get(b).gate);
        const out = alloc(A.h, A.w, A.c);
        step('gate', out, [A.t, B.t, null], (u) => gl.uniform4i(u.sb, B.w, B.h, B.cols, B.n));
        val.set(r, out);
        release(b);
      } else throw new Error('unknown network layer ' + o.code);
      release(a);
    }
    if (gl.getError()) throw new Error('the network does not fit this graphics processor');
    return plan;
  }

  /** Queue one run. @param {object} plan @param {number[][]} points up to 16 [x, y] in 0..1 */
  run(plan, points) {
    const gl = this.gl;
    const n = Math.min(16, points.length);
    const pts = new Float32Array(32);
    const place = (v) => Math.min(plan.size - 1, Math.max(0, Math.floor(v * plan.size)));
    for (let i = 0; i < n; i++) pts.set([place(points[i][0]), place(points[i][1])], i * 2);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    let current = null;
    for (const s of plan.steps) {
      const e = this.programs[s.name];
      if (current !== e) gl.useProgram(e.p);
      current = e;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.out.t, 0);
      gl.viewport(0, 0, s.out.tw, s.out.th);
      s.tex.forEach((t, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, t || s.tex[0] || s.tex[1]); // an unused sampler still needs a texture
      });
      if (e.u.so) gl.uniform3i(e.u.so, s.out.w, s.out.h, s.out.cols);
      s.set(e.u);
      if (s.name === 'first') {
        gl.uniform2fv(e.u.pts, pts);
        gl.uniform1i(e.u.np, n);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }
}
