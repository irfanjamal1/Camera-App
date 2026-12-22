// A camera that really turns: a pinhole view (67.5 degrees along the long side) of a wide picture wrapped around the
// phone. mock-camera.js can only slide a flat picture past the lens, which no turning camera does.
// The view is drawn into the picture that the simulated camera shows, so everything else works as usual.

/** Adds window.__wide (the scene) and window.__turn: {x, y, roll, light, speed}. x, y: where the middle of the camera points, in pixels
 *  of the scene, from its left edge and its middle row; roll in radians; speed in pixels per second. */
export function turningCamera(page, { w = 960, h = 1280, wide = 5600, high = 1560 } = {}) {
  return page.evaluate(
    ([w, h, W, H]) => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const x = c.getContext('2d', { willReadFrequently: true });
      const g = x.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, '#31507a');
      g.addColorStop(0.5, '#9a8f6a');
      g.addColorStop(1, '#3f6b4c');
      x.fillStyle = g;
      x.fillRect(0, 0, W, H);
      let s = 77;
      const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
      for (let i = 0; i < 1500; i++) {
        x.fillStyle = `hsl(${Math.floor(r() * 360)},${40 + r() * 40}%,${28 + r() * 40}%)`;
        const px = r() * W;
        const py = r() * H;
        const sz = 10 + r() * 80;
        if (r() < 0.5) x.fillRect(px, py, sz, sz * (0.4 + r()));
        else {
          x.beginPath();
          x.arc(px, py, sz / 2, 0, 7);
          x.fill();
        }
      }
      window.__wide = c;
      const f = 0.748 * Math.max(w, h);
      const view = document.createElement('canvas');
      view.width = w;
      view.height = h;
      const gl = view.getContext('webgl', { preserveDrawingBuffer: true, alpha: false });
      const shader = (type, src) => {
        const o = gl.createShader(type);
        gl.shaderSource(o, src);
        gl.compileShader(o);
        if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o));
        return o;
      };
      const p = gl.createProgram();
      gl.attachShader(p, shader(gl.VERTEX_SHADER, 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }'));
      gl.attachShader(
        p,
        shader(
          gl.FRAGMENT_SHADER,
          `precision highp float; uniform sampler2D t; uniform vec2 size, scene, aim; uniform float f, roll, light;
          void main() {
            vec2 q = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) - size / 2.;
            q = vec2(q.x * cos(roll) - q.y * sin(roll), q.x * sin(roll) + q.y * cos(roll));
            float a = atan(aim.y / f);
            vec3 d = vec3(q.x, q.y * cos(a) + f * sin(a), f * cos(a) - q.y * sin(a));
            vec2 at = vec2(atan(d.x, d.z) * f + aim.x, d.y / length(d.xz) * f + scene.y / 2.) / scene;
            gl_FragColor = vec4(texture2D(t, at).rgb * light, 1.);
          }`
        )
      );
      gl.linkProgram(p);
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.bindAttribLocation(p, 0, 'a');
      gl.vertexAttribPointer(gl.getAttribLocation(p, 'a'), 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, c);
      for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      const u = (n) => gl.getUniformLocation(p, n);
      gl.uniform2f(u('size'), w, h);
      gl.uniform2f(u('scene'), W, H);
      gl.uniform1f(u('f'), f);
      const [aim, roll, light] = [u('aim'), u('roll'), u('light')];
      const t = (window.__turn = { x: 900, y: 0, roll: 0, light: 1, speed: 0, hand: null, f });
      let last = performance.now();
      const draw = () => {
        const now = performance.now();
        t.x += (t.speed * (now - last)) / 1000;
        if (t.hand) t.hand(t, now);
        last = now;
        gl.uniform2f(aim, t.x, t.y);
        gl.uniform1f(roll, t.roll);
        gl.uniform1f(light, t.light);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      draw();
      setInterval(draw, 1000 / 30);
      window.__mock.pan = null;
      window.__mock.image = view;
    },
    [w, h, wide, high]
  );
}

/** Gray values of a stored picture (or, without id, of the scene). */
async function grays(page, id) {
  const { w, h, data } = await page.evaluate(async (id) => {
    const src = id ? await createImageBitmap((await window.__cam.store.get(id)).blob) : window.__wide;
    const c = document.createElement('canvas');
    [c.width, c.height] = [src.width, src.height];
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const g = new Uint8Array(c.width * c.height);
    for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    let s = '';
    for (let i = 0; i < g.length; i += 32768) s += String.fromCharCode(...g.subarray(i, i + 32768));
    return { w: c.width, h: c.height, data: btoa(s) };
  }, id);
  return { w, h, g: Buffer.from(data, 'base64') };
}

let scene = null;
/** Compare a stored panorama with the scene it was taken of; see judge(). */
export async function compareWithScene(page, id, x0, x1, y = 0) {
  scene ??= await grays(page);
  return judge(await grays(page, id), scene, { x0, x1, y });
}

/**
 * Compare a panorama with what a perfect sweep would have made of the scene, between the first and the last middle of the camera (the
 * ends keep the camera's own perspective). How many rows the crop took from the top is found out first.
 * @param {{w: number, h: number, g: Uint8Array}} pic
 * @param {{w: number, h: number, g: Uint8Array}} wide
 * @param {{x0: number, x1: number, y: number}} o where the middle of the camera pointed first and last, and how much lower than the
 *   middle row of the scene, in pixels of the scene
 * @returns {{w: number, h: number, expect: number, zncc: number, jump: {p95: number, max: number, n: number}, light: number, black: number}}
 *   zncc: likeness (1 = same); jump: how far places 48 pixels apart are displaced against each other, in pixels (an even stretch along a
 *   row does not count); light: largest change of brightness (as a share) between columns 64 pixels apart that is not in the scene; black:
 *   empty pixels along the four edges
 */
export function judge(pic, wide, { x0, x1, y = 0, half = 480, high = 1280, f = 0.748 * high }) {
  const { w, h, g: P } = pic;
  const dir = x1 < x0 ? -1 : 1;
  const tilt = Math.atan(y / f);
  const span = Math.abs(x1 - x0) * Math.cos(tilt);
  const lo = dir > 0 ? half : w - half - Math.round(span); // columns of the picture that are compared
  const hi = Math.min(w, lo + Math.round(span));

  // The perfect sweep, with a margin around: columns of the picture, rows of the camera.
  const M = 110;
  const EW = w + 2 * M;
  const E = new Float32Array(EW * (high + 2 * M));
  const cols = Float64Array.from({ length: EW }, (_, i) => Math.min(wide.w - 1.01, Math.max(0, x0 + (i - M - (dir > 0 ? half : w - half)) / Math.cos(tilt))));
  for (let j = 0; j < high + 2 * M; j++) {
    const v = Math.min(wide.h - 1.01, Math.max(0, wide.h / 2 - 0.5 + f * Math.tan(Math.atan((j - M + 0.5 - high / 2) / f) + tilt)));
    const row = Math.floor(v) * wide.w;
    const b = v - Math.floor(v);
    for (let i = 0; i < EW; i++) {
      const c = Math.floor(cols[i]);
      const a = cols[i] - c;
      const p = row + c;
      E[j * EW + i] = (wide.g[p] * (1 - a) + wide.g[p + 1] * a) * (1 - b) + (wide.g[p + wide.w] * (1 - a) + wide.g[p + wide.w + 1] * a) * b;
    }
  }

  // Rows cut at the top, and a start that was not where it was thought to be.
  let [top, side, least] = [0, 0, Infinity];
  for (let t = -4; t <= high - h + 4; t += 2) for (let d = -60; d <= 60; d += 2) {
    let [s, ss, n] = [0, 0, 0];
    for (let j = 40; j < h - 40; j += 9) for (let i = lo; i < hi; i += 9) {
      const v = P[j * w + i] - E[(j + t + M) * EW + i + d + M];
      s += v;
      ss += v * v;
      n++;
    }
    const cost = ss / n - (s / n) ** 2;
    if (cost < least) [least, top, side] = [cost, t, d];
  }
  const should = (i, j) => E[(j + top + M) * EW + i + side + M];

  // Likeness, on squares of 4 x 4 pixels.
  let [n, a, b, aa, bb, ab] = [0, 0, 0, 0, 0, 0];
  for (let j = 8; j + 12 < h; j += 4) for (let i = lo; i + 4 < hi; i += 4) {
    let [p, q] = [0, 0];
    for (let k = 0; k < 16; k++) {
      p += P[(j + (k >> 2)) * w + i + (k & 3)];
      q += should(i + (k & 3), j + (k >> 2));
    }
    n++;
    a += p;
    b += q;
    aa += p * p;
    bb += q * q;
    ab += p * q;
  }
  const zncc = (ab - (a * b) / n) / Math.sqrt((aa - (a * a) / n) * (bb - (b * b) / n));

  // Where does each small patch belong? Only patches that can tell: with edges in more than one direction, and well inside.
  const N = 36;
  const IN = 6;
  const jumps = [];
  const place = (px, py, near) => {
    let [xx, yy, xy, m, mm] = [0, 0, 0, 0, 0];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const q = (py + j) * w + px + i;
      m += P[q];
      mm += P[q] * P[q];
      if (i < IN || j < IN || i >= N - IN || j >= N - IN) continue;
      const [gx, gy] = [P[q + 1] - P[q - 1], P[q + w] - P[q - w]];
      xx += gx * gx;
      yy += gy * gy;
      xy += gx * gy;
    }
    if ((xx + yy - Math.hypot(xx - yy, 2 * xy)) / 2 / (N - 2 * IN) ** 2 < 15) return null;
    const cost = (dx, dy) => {
      let [s, ss] = [0, 0];
      for (let j = 0; j < N; j += 2) for (let i = 0; i < N; i += 2) {
        const d = P[(py + j) * w + px + i] - should(px + i + dx, py + j + dy);
        s += d;
        ss += d * d;
      }
      return (ss - (4 * s * s) / (N * N)) / ((N * N) / 4);
    };
    let [best, bx, by] = [Infinity, 0, 0];
    const look = (cx, cy, r, step) => {
      for (let dy = -r; dy <= r; dy += step) for (let dx = -r; dx <= r; dx += step) {
        const c = Math.abs(cx + dx) > 40 || Math.abs(cy + dy) > 40 ? Infinity : cost(cx + dx, cy + dy);
        if (c < best) [best, bx, by] = [c, cx + dx, cy + dy];
      }
    };
    // Between whole pixels: where the best place really is, and how little difference is left there.
    const exact = () => {
      const at = [bx, by];
      let left = best;
      for (const [k, l, r] of [[0, cost(bx - 1, by), cost(bx + 1, by)], [1, cost(bx, by - 1), cost(bx, by + 1)]]) {
        const bend = l - 2 * best + r;
        if (!(bend > 1e-6)) continue;
        const off = Math.max(-0.5, Math.min(0.5, (l - r) / (2 * bend)));
        at[k] += off;
        left -= (off * (l - r)) / 4;
      }
      return left < 0.3 * (mm / N ** 2 - (m / N ** 2) ** 2) ? at : null;
    };
    if (near) {
      look(Math.round(near[0]), Math.round(near[1]), 6, 2);
      look(bx, by, 1, 1);
      const at = exact();
      if (at) return at;
    }
    best = Infinity;
    look(0, 0, 24, 2);
    look(bx, by, 1, 1);
    return exact() || 'torn'; // nothing near in the scene looks like it
  };
  let last = null;
  for (let r = 0; r < 33; r++) {
    const py = Math.round(4 + (r / 32) * (h - N - 8));
    const row = [];
    for (let px = lo; px + N < hi; px += 8) {
      const at = place(px, py, last);
      if (at && at !== 'torn') last = at;
      row.push(at);
    }
    const steps = [];
    for (let i = 6; i < row.length; i++) {
      if (row[i] === 'torn') jumps.push(R_TORN);
      else if (row[i] && row[i - 6] && row[i - 6] !== 'torn') steps.push([row[i][0] - row[i - 6][0], row[i][1] - row[i - 6][1]]);
    }
    const usual = [0, 1].map((c) => steps.map((v) => v[c]).sort((p, q) => p - q)[steps.length >> 1] || 0);
    for (const v of steps) jumps.push(Math.hypot(v[0] - usual[0], v[1] - usual[1]));
  }
  jumps.sort((p, q) => p - q);
  const share = (k) => jumps[Math.min(jumps.length - 1, Math.floor(jumps.length * k))];

  // Brightness along the picture.
  const ratio = [];
  for (let i = lo; i + 16 <= hi; i += 16) {
    let [p, q] = [0, 0];
    for (let j = 8; j < h - 8; j += 3) for (let k = 0; k < 16; k++) {
      p += P[j * w + i + k];
      q += should(i + k, j);
    }
    ratio.push(p / q);
  }
  const even = ratio.map((v, i) => (ratio[Math.max(0, i - 1)] + v + ratio[Math.min(ratio.length - 1, i + 1)]) / 3);
  let light = 0;
  for (let i = 0; i + 4 < even.length; i++) light = Math.max(light, Math.abs(even[i + 4] / even[i] - 1));

  // Nothing in the scene is black, so black at an edge is a place no picture was laid on.
  let black = 0;
  for (let i = 0; i < w; i++) for (const j of [0, 1, h - 2, h - 1]) if (P[j * w + i] < 12) black++;
  for (let j = 0; j < h; j++) for (const i of [0, 1, w - 2, w - 1]) if (P[j * w + i] < 12) black++;
  return { w, h, expect: span + 2 * half, zncc, jump: { p50: share(0.5), p95: share(0.95), max: share(1), n: jumps.length }, light, black, top, side };
}
const R_TORN = 24; // what a torn place counts, in pixels
