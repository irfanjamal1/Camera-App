// Paints the camera picture onto a canvas whose every picture is recorded (front camera).
//
// WebKit copies a 2D canvas from the graphics chip to main memory for each recorded picture (8 MB at 1080p, 30 times a second).
// A WebGL canvas stays on the chip. So WebGL does it where a check shows that it works; the 2D canvas is the fallback.

import { directCapture } from './codec.js';
import { makeCanvas, freeCanvas, even, log } from './util.js';

export function fitDims(vw, vh, maxLong) {
  const s = Math.min(1, maxLong / Math.max(vw, vh));
  return { w: even(vw * s), h: even(vh * s) };
}

/** The part of a vw x vh picture that covers a canvas of shape w x h (centre crop). */
function cover(vw, vh, w, h) {
  const ar = w / h;
  let sw = vw;
  let sh = vw / ar;
  if (sh > vh) {
    sh = vh;
    sw = vh * ar;
  }
  return [(vw - sw) / 2, (vh - sh) / 2, sw, sh];
}

/** Draw the current video frame so it covers the canvas (centre crop), optionally mirrored. */
export function drawCover(ctx, video, W, H, mirror) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  if (mirror) {
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, ...cover(vw, vh, W, H), 0, 0, W, H);
  if (mirror) ctx.restore();
  return true;
}

class FlatPainter {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.gpu = false;
  }

  draw(video, mirror) {
    return drawCover(this.ctx, video, this.canvas.width, this.canvas.height, mirror);
  }

  free() {
    freeCanvas(this.canvas);
  }
}

const VERTEX = `#version 300 es
uniform vec4 part; // of the picture: left, top, width, height (0-1)
out vec2 at;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; // one triangle that covers the canvas
  at = part.xy + vec2(p.x, 1.0 - p.y) * part.zw;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D picture;
in vec2 at;
out vec4 color;
void main() { color = vec4(texture(picture, at).rgb, 1.0); }`;

class GpuPainter {
  constructor(canvas) {
    this.canvas = canvas;
    this.gpu = true;
    // preserveDrawingBuffer: Safari 17.4 to 18.3 may look at the canvas after its buffer was cleared for the next picture.
    const gl = (this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, failIfMajorPerformanceCaveat: true }));
    if (!gl) throw new Error('no WebGL 2');
    const program = gl.createProgram();
    for (const [kind, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const s = gl.createShader(kind);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('painter shader: ' + gl.getProgramInfoLog(program));
    gl.useProgram(program);
    this.part = gl.getUniformLocation(program, 'part');
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  draw(video, mirror) {
    const { gl, canvas } = this;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || gl.isContextLost()) return false;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    const [x, y, w, h] = cover(vw, vh, canvas.width, canvas.height);
    if (mirror) gl.uniform4f(this.part, (x + w) / vw, y / vh, -w / vw, h / vh);
    else gl.uniform4f(this.part, x / vw, y / vh, w / vw, h / vh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  free() {
    const lose = this.gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext(); // the number of WebGL contexts is limited; do not wait for the garbage collector
    freeCanvas(this.canvas);
  }
}

/** Brightness of 8 x 8 areas of a picture that source(g) paints 64 x 64. Averages, because WebGL and the 2D canvas scale down differently. */
export function areas(source) {
  const g = makeCanvas(64, 64).getContext('2d', { willReadFrequently: true });
  source(g);
  const d = g.getImageData(0, 0, 64, 64).data;
  const sum = new Array(64).fill(0);
  for (let i = 0; i < 4096; i++) sum[((i >> 9) << 3) | ((i >> 3) & 7)] += (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) / 64;
  return sum;
}

/** @returns {{off: number, contrast: number, like: number}} mean difference, contrast of b, how alike the patterns are (1 = the same) */
function compare(a, b) {
  const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  a.forEach((v, i) => ((ab += (v - ma) * (b[i] - mb)), (aa += (v - ma) ** 2), (bb += (b[i] - mb) ** 2)));
  return { off: mean(a.map((v, i) => Math.abs(v - b[i]))), contrast: Math.sqrt(bb / b.length), like: ab / Math.sqrt(aa * bb || 1) };
}

let gpuOk = null; // decided once per visit

/** Is a WebGL canvas right for recording here? It must reach the encoder as drawn, and show what the 2D canvas shows. */
export function gpuPaints(video) {
  if (gpuOk !== null || !video.videoWidth) return !!gpuOk;
  const t0 = performance.now();
  let p = null;
  let ok = false;
  let sure = true;
  let r = {};
  try {
    p = new GpuPainter(makeCanvas(64, 64));
    if (directCapture(p) && p.draw(video, true)) {
      r = compare(areas((g) => g.drawImage(p.canvas, 0, 0)), areas((g) => drawCover(g, video, 64, 64, true)));
      // Colours may differ a little (the 2D canvas converts to sRGB, WebGL takes them as they are); black, sideways or upside down may not.
      sure = r.contrast > 4; // nothing to see in the dark: good enough for now, looked at again next time
      ok = r.off < 40 && (!sure || r.like > 0.9);
    }
  } catch (e) {
    log('painter check', e);
  }
  if (p) p.free();
  if (sure) gpuOk = ok;
  log('painter', { gpu: ok, off: +(r.off || 0).toFixed(1), like: +(r.like || 0).toFixed(3), contrast: +(r.contrast || 0).toFixed(1), ms: Math.round(performance.now() - t0) });
  return ok;
}

/** A canvas of this size and something that paints the video on it: draw(video, mirror), free(). */
export function painter(video, w, h) {
  if (gpuPaints(video)) {
    try {
      return new GpuPainter(makeCanvas(w, h));
    } catch (e) {
      log('painter', e);
      gpuOk = false;
    }
  }
  return new FlatPainter(makeCanvas(w, h));
}
