// The file of the outline network. subject.bin (3.2 MB, weights in 8 bits, made by tools/pack-subject.mjs) becomes
// the original .tflite with half-float weights again, and the few parts of it that net.js draws with are read out.

const MAGIC = 0x31425553; // "SUB1"

/** Operator numbers of the TFLite file format. */
export const OP = { ADD: 0, CONCAT: 2, CONV: 3, DEPTHWISE: 4, DEQUANT: 6, LOGISTIC: 14, MUL: 18, RESIZE: 23, MEAN: 40 };

const f32 = new Float32Array(1);
const bits = new Uint32Array(f32.buffer);
/** Nearest half-float bits of a number (no NaN or infinity in here). */
function half(v) {
  f32[0] = v;
  const x = bits[0];
  const sign = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 255) - 112;
  const m = x & 0x7fffff;
  if (e <= 0) {
    // subnormal or zero
    if (e < -10) return sign;
    const full = m | 0x800000;
    const shift = 14 - e;
    const h = full >>> shift;
    const left = full & ((1 << shift) - 1);
    const mid = 1 << (shift - 1);
    return sign | (h + (left > mid || (left === mid && h & 1) ? 1 : 0));
  }
  const h = (e << 10) | (m >>> 13);
  const left = m & 0x1fff;
  return sign | (h + (left > 0x1000 || (left === 0x1000 && h & 1) ? 1 : 0));
}

/** @param {Uint8Array} src subject.bin @returns {Uint8Array} the .tflite file */
export function unpackModel(src) {
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const get = (i) => dv.getUint32(i * 4, true);
  if (get(0) !== MAGIC) throw new Error('not a packed model');
  const out = new Uint8Array(get(1));
  const o16 = new Uint16Array(out.buffer);
  const n = get(2);
  let from = 12 + n * 16;
  let at = 0;
  for (let k = 0; k <= n; k++) {
    // the graph, the biases and the metadata: everything that is not a kernel
    const end = k < n ? get(3 + k * 4) : out.length;
    out.set(src.subarray(from, from + end - at), at);
    from += end - at;
    at = k < n ? end + get(4 + k * 4) * 2 : end;
  }
  const lut = new Uint16Array(256);
  for (let k = 0; k < n; k++) {
    const to = get(3 + k * 4) / 2;
    const count = get(4 + k * 4);
    const ch = get(5 + k * 4);
    const depthwise = get(6 + k * 4) === 1;
    const per = count / ch;
    const q = from + ch * 4;
    const step = depthwise ? ch : 1; // depthwise kernels keep their channels side by side
    for (let c = 0; c < ch; c++) {
      const scale = dv.getFloat32(from + c * 4, true);
      for (let v = 0; v < 256; v++) lut[v] = half(((v << 24) >> 24) * scale);
      const first = depthwise ? c : c * per;
      for (let j = 0; j < per; j++) o16[to + first + j * step] = lut[src[q + first + j * step]];
    }
    from = q + count;
  }
  if (from !== src.length) throw new Error('the packed model is damaged');
  return out;
}

/**
 * The parts of a .tflite file (a flatbuffer) that matter here: tensors with their shape and half-float data, and
 * the operators in order. `at` and `size` say where in the file the data of a tensor lies.
 * @param {Uint8Array} file
 */
export function readGraph(file) {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const u32 = (p) => dv.getUint32(p, true);
  const field = (t, i) => {
    const vt = t - dv.getInt32(t, true);
    const o = 4 + i * 2;
    const f = o < dv.getUint16(vt, true) ? dv.getUint16(vt + o, true) : 0;
    return f ? t + f : 0;
  };
  const ref = (p) => (p ? p + u32(p) : 0);
  const items = (p) => {
    p = ref(p);
    return Array.from({ length: p ? u32(p) : 0 }, (_, i) => p + 4 + i * 4);
  };
  const ints = (p) => items(p).map((q) => dv.getInt32(q, true));
  const byte = (p) => (p ? dv.getInt8(p) : 0);
  const root = u32(0);
  const buffers = items(field(root, 4)).map(ref);
  const codes = items(field(root, 1))
    .map(ref)
    .map((c) => Math.max(byte(field(c, 0)), field(c, 3) ? u32(field(c, 3)) : 0));
  const g = ref(items(field(root, 2))[0]);
  const tensors = items(field(g, 0))
    .map(ref)
    .map((t) => {
      const b = field(t, 2) ? field(buffers[u32(field(t, 2))], 0) : 0;
      const d = b ? ref(b) : 0;
      const size = d ? u32(d) : 0;
      const at = size ? d + 4 : 0;
      const start = file.byteOffset + at;
      return { shape: ints(field(t, 0)), at, size, data: size ? new Uint16Array(file.buffer.slice(start, start + size)) : null };
    });
  const ops = items(field(g, 3))
    .map(ref)
    .map((o) => {
      const opt = ref(field(o, 4));
      const code = codes[field(o, 0) ? u32(field(o, 0)) : 0];
      const stride = opt && field(opt, 1) ? dv.getInt32(field(opt, 1), true) : 0;
      const act = !opt ? 0 : code === OP.CONV ? byte(field(opt, 3)) : code === OP.DEPTHWISE ? byte(field(opt, 4)) : 0;
      return { code, in: ints(field(o, 1)), out: ints(field(o, 2)), stride, act };
    });
  return { tensors, ops, input: ints(field(g, 1))[0], output: ints(field(g, 2))[0] };
}
