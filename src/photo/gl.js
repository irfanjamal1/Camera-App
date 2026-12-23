// Small WebGL2 layer for image processing: full-screen passes from textures into textures.
//
// Rules it follows for WebKit (read in its source):
// - camera frames enter through texImage2D(RGBA8) only; every other form is copied by the processor
// - a new texture is cleared before anything else touches it, or it is zero-filled row by row
// - one texture per pyramid level, no mipmaps; nothing ever waits for the graphics processor

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

/** format name -> [internal format, format, type, bytes per pixel] */
const FORMATS = {
  r8: ['R8', 'RED', 'UNSIGNED_BYTE', 1],
  rg8: ['RG8', 'RG', 'UNSIGNED_BYTE', 2],
  rgba8: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE', 4],
  r16f: ['R16F', 'RED', 'HALF_FLOAT', 2],
  rg16f: ['RG16F', 'RG', 'HALF_FLOAT', 4],
  rgba16f: ['RGBA16F', 'RGBA', 'HALF_FLOAT', 8],
};

/** An error after which the whole worker has to be replaced: only a new one starts clean. */
export const fatal = (why) => Object.assign(new Error(why), { fatal: true });

/** @typedef {{t: WebGLTexture, w: number, h: number, format: string, key: string, bytes: number}} Tex */

export class Gpu {
  /** @param {HTMLCanvasElement | OffscreenCanvas} canvas */
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no WebGL2');
    if (gl.isContextLost()) throw fatal('graphics context lost'); // from the start (WebKit bug 303827): a new worker may get a good one
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('no half-float targets');
    /** @type {WebGL2RenderingContext} */
    this.gl = gl;
    this.canvas = canvas;
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    this.fbo = gl.createFramebuffer();
    gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.DITHER);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    this.programs = new Map();
    /** @type {Set<Tex>} */
    this.live = new Set();
    /** @type {Map<string, Tex[]>} */
    this.pool = new Map();
    this.bytes = 0;
    this.peak = 0;
    this.count = 0;
  }

  get lost() {
    return this.gl.isContextLost();
  }

  /** Start compiling; the result is collected on first use or by ready(). */
  compile(key, source) {
    const known = this.programs.get(key);
    if (known) return known;
    const gl = this.gl;
    const program = gl.createProgram();
    const shaders = [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, HEAD + source]].map(([type, text]) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      gl.attachShader(program, s);
      return s;
    });
    gl.linkProgram(program);
    const entry = { key, program, shaders, uniforms: null };
    this.programs.set(key, entry);
    return entry;
  }

  /** Wait, without blocking, until every program has been compiled. */
  async ready() {
    const gl = this.gl;
    for (const entry of this.programs.values()) {
      while (this.parallel && !entry.uniforms && !gl.isContextLost() && !gl.getProgramParameter(entry.program, this.parallel.COMPLETION_STATUS_KHR)) await pause(4);
      this._link(entry);
    }
  }

  _link(entry) {
    if (entry.uniforms) return;
    const gl = this.gl;
    const { program } = entry;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw fatal('graphics context lost');
      throw new Error('shader ' + entry.key + ': ' + entry.shaders.map((s) => gl.getShaderInfoLog(s)).join(' ').trim() + gl.getProgramInfoLog(program));
    }
    entry.shaders.forEach((s) => gl.deleteShader(s));
    entry.uniforms = {};
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const { name, type, size } = gl.getActiveUniform(program, i);
      entry.uniforms[name.replace('[0]', '')] = { at: gl.getUniformLocation(program, name), type, list: size > 1 };
    }
  }

  /** A render target. Freed ones are handed out again, so a burst allocates only once. */
  texture(w, h, format, nearest = false) {
    const gl = this.gl;
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const key = w + 'x' + h + format + nearest;
    const spare = this.pool.get(key);
    let tex = spare && spare.pop();
    if (!tex) {
      const [internal, , , size] = FORMATS[format];
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl[internal], w, h);
      this._sampling(nearest ? gl.NEAREST : gl.LINEAR);
      this._attach(t);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      tex = { t, w, h, format, key, bytes: w * h * size };
      this.bytes += tex.bytes;
      this.peak = Math.max(this.peak, this.bytes);
    }
    this.live.add(tex);
    return tex;
  }

  _sampling(filter) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _attach(t) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  }

  /** Hand textures back for reuse. */
  free(...list) {
    for (const tex of list) {
      if (!tex || !this.live.delete(tex)) continue;
      if (!this.pool.has(tex.key)) this.pool.set(tex.key, []);
      this.pool.get(tex.key).push(tex);
    }
  }

  /** Give the memory of all unused textures back to the system. */
  trim() {
    for (const list of this.pool.values()) {
      for (const tex of list) {
        this.gl.deleteTexture(tex.t);
        this.bytes -= tex.bytes;
      }
    }
    this.pool.clear();
  }

  /** Put a camera frame (video, VideoFrame) or any picture of w x h into the upload texture. */
  upload(source, w, h) {
    const gl = this.gl;
    if (!this.input) this.input = { t: gl.createTexture(), w: 0, h: 0, bytes: 0 };
    const tex = this.input;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    // iOS up to 17.3 can take a new frame for the one already in the texture and skip the copy;
    // attaching and detaching the texture makes it forget.
    this._attach(tex.t);
    this._attach(null);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this._sampling(gl.LINEAR); // iOS 16 resets these on every upload
    this.bytes += w * h * 4 - tex.bytes;
    this.peak = Math.max(this.peak, this.bytes);
    Object.assign(tex, { w, h, bytes: w * h * 4 });
    return tex;
  }

  /** Size of the canvas. Setting it, even to the same value, costs new memory, so only when it changes. */
  resize(w, h) {
    const { canvas } = this;
    if (canvas.width === w && canvas.height === h) return;
    this.bytes += (w * h - canvas.width * canvas.height) * 4;
    this.peak = Math.max(this.peak, this.bytes);
    canvas.width = w;
    canvas.height = h;
  }

  /** Release the upload texture (it is as large as a frame). */
  dropInput() {
    if (!this.input) return;
    this.gl.deleteTexture(this.input.t);
    this.bytes -= this.input.bytes;
    this.input = null;
  }

  /** Fill a small texture from a typed array. */
  data(tex, array) {
    const gl = this.gl;
    const [, format, type] = FORMATS[tex.format];
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tex.w, tex.h, gl[format], gl[type], array);
  }

  /**
   * One pass over the whole target.
   * @param {object} entry from compile()
   * @param {Tex | null} target null: the canvas
   * @param {Record<string, any>} uniforms numbers, arrays or textures by name
   * @param {boolean} add add to what the target already holds
   */
  pass(entry, target, uniforms, add = false) {
    const gl = this.gl;
    this._link(entry);
    gl.useProgram(entry.program);
    if (target) this._attach(target.t);
    else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, target ? target.w : this.canvas.width, target ? target.h : this.canvas.height);
    let unit = 0;
    for (const name in uniforms) {
      const u = entry.uniforms[name];
      const v = uniforms[name];
      if (!u) continue; // removed by the compiler
      if (u.type === gl.SAMPLER_2D) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, v.t);
        gl.uniform1i(u.at, unit++);
      } else if (u.type === gl.FLOAT) u.list ? gl.uniform1fv(u.at, v) : gl.uniform1f(u.at, v);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2fv(u.at, v);
      else if (u.type === gl.FLOAT_VEC3) gl.uniform3fv(u.at, v);
      else if (u.type === gl.FLOAT_VEC4) gl.uniform4fv(u.at, v);
      else if (u.type === gl.INT) gl.uniform1i(u.at, v);
      else throw new Error('uniform ' + name);
    }
    if (add) gl.enable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (add) gl.disable(gl.BLEND);
  }

  /** Resolves once everything asked for so far has been drawn. Never blocks. */
  async done(limit = 8000) {
    const gl = this.gl;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const t0 = performance.now();
    try {
      for (;;) {
        if (!fence || gl.isContextLost()) throw fatal('graphics context lost');
        const s = gl.clientWaitSync(fence, 0, 0);
        if (s === gl.ALREADY_SIGNALED || s === gl.CONDITION_SATISFIED) return;
        if (s === gl.WAIT_FAILED) throw fatal('graphics context lost');
        if (performance.now() - t0 > limit) throw fatal('the graphics processor does not answer');
        await pause(2);
      }
    } finally {
      if (fence) gl.deleteSync(fence);
    }
  }

  /** Read a small rgba8 texture: copied into a buffer first, fetched when it is ready. */
  async read(tex) {
    const gl = this.gl;
    const out = new Uint8Array(tex.w * tex.h * 4);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, out.length, gl.STREAM_READ);
    this._attach(tex.t);
    gl.readPixels(0, 0, tex.w, tex.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    try {
      await this.done();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      return out;
    } finally {
      gl.deleteBuffer(buffer);
    }
  }

  /**
   * Resolves when everything drawn so far really has been drawn; throws when it has not. In the background iOS drops
   * graphics work without an error (until iOS 16 also when memory runs out), and the picture is left as it was. So
   * a number is drawn last, and has to arrive.
   */
  async settled() {
    const gl = this.gl;
    const error = gl.getError(); // waits for the graphics process: once per picture, not per step
    if (error) throw fatal(error === gl.OUT_OF_MEMORY ? 'out of graphics memory' : 'graphics error ' + error);
    const n = (this.count = (this.count % 255) + 1);
    const t = this.texture(1, 1, 'rgba8', true);
    this._attach(t.t);
    gl.clearColor(n / 255, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const px = await this.read(t);
    this.free(t);
    if (px[0] !== n) throw new Error('the picture was not drawn');
  }

  /** Release all memory: textures, in use or not, and the canvas. */
  reset() {
    this.free(...this.live);
    this.trim();
    this.dropInput();
    this.resize(1, 1);
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
