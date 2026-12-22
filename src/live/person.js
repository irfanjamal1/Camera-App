// The person model (MediaPipe Selfie Segmentation, Apache-2.0) in WebAssembly, with nothing of the page in it:
// it runs in its own worker (worker.js) and, only where a worker does not start, on the page.
//
// Frames never leave the device: runtime and model are served from this site, and both are compared with the
// checksums fixed when the app was built before they are used.

import checksums from '../checksums.js';

// Minimal module using a SIMD opcode; validates only where WebAssembly SIMD exists.
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

function simdSupported() {
  try {
    return WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

/** Download one of the app's own binary components and verify it before it is used. @param {string} base address of the app's folder */
export async function fetchBytes(base, path) {
  const res = await fetch(new URL(path, base).href, { credentials: 'omit', redirect: 'error' });
  if (!res.ok) throw new Error('Could not load ' + path + ' (' + res.status + ')');
  const buffer = await res.arrayBuffer();
  const want = checksums[path];
  if (!want) throw new Error('No checksum is known for ' + path);
  if (!(typeof crypto === 'object' && crypto.subtle)) throw new Error('This browser cannot verify downloads (HTTPS is required)');
  let hex = '';
  for (const b of new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))) hex += b.toString(16).padStart(2, '0');
  if (hex !== want) throw new Error('A downloaded component did not match its checksum: ' + path);
  return buffer;
}

export class PersonModel {
  /** @param {string} base address of the app's folder */
  static async load(base) {
    const simd = simdSupported();
    const [wasmBinary, model, glue] = await Promise.all([
      fetchBytes(base, simd ? 'vendor/tflite/tflite-simd.wasm' : 'vendor/tflite/tflite.wasm'),
      fetchBytes(base, 'vendor/models/selfie_segmentation.tflite'),
      simd ? import('../vendor/tflite-simd.js') : import('../vendor/tflite.js'),
    ]);
    const tfl = await glue.default({ wasmBinary, print: () => {}, printErr: () => {} });
    tfl.HEAPU8.set(new Uint8Array(model), tfl._getModelBufferMemoryOffset());
    const rc = tfl._loadModel(model.byteLength);
    if (rc !== 0) throw new Error('Segmentation model failed to load (' + rc + ')');
    const m = new PersonModel();
    m.tfl = tfl;
    m.simd = simd;
    m.iw = tfl._getInputWidth();
    m.ih = tfl._getInputHeight();
    m.ow = tfl._getOutputWidth();
    m.oh = tfl._getOutputHeight();
    m.oc = tfl._getOutputChannelCount();
    if (tfl._getInputChannelCount() !== 3 || m.iw < 16 || m.ow < 16) throw new Error('Unexpected model shape');
    m.inAt = tfl._getInputMemoryOffset() >> 2;
    m.outAt = tfl._getOutputMemoryOffset() >> 2;
    return m;
  }

  /**
   * @param {Uint8Array | Uint8ClampedArray} rgba picture of w x h, squeezed into the model's own format whatever its shape
   * @returns {{mask: Uint8Array, w: number, h: number}} how sure the model is that a point belongs to a person (0..255)
   */
  run(rgba, w, h) {
    const { tfl, iw, ih, oc } = this;
    if (rgba.length < w * h * 4) throw new Error('picture and size do not match');
    toInput(rgba, w, h, tfl.HEAPF32, this.inAt, iw, ih);
    tfl._runInference();
    const heap = tfl.HEAPF32; // a new view if the memory grew
    const mask = new Uint8Array(this.ow * this.oh);
    for (let i = 0, o = this.outAt; i < mask.length; i++, o += oc) {
      // One value, or two (background, person) that still have to be compared.
      const p = oc === 1 ? heap[o] : 1 / (1 + Math.exp(heap[o] - heap[o + 1]));
      mask[i] = p <= 0 ? 0 : p >= 1 ? 255 : p * 255 + 0.5;
    }
    return { mask, w: this.ow, h: this.oh };
  }
}

/** Pixels to the model's numbers (0..1). Another size than the model's is averaged down, or stretched. */
export function toInput(rgba, w, h, out, at, iw, ih) {
  const k = 1 / 255;
  if (w === iw && h === ih) {
    for (let i = 0, j = at, n = w * h * 4; i < n; i += 4, j += 3) {
      out[j] = rgba[i] * k;
      out[j + 1] = rgba[i + 1] * k;
      out[j + 2] = rgba[i + 2] * k;
    }
    return;
  }
  for (let y = 0, j = at; y < ih; y++) {
    const y0 = Math.min(h - 1, Math.floor((y * h) / ih));
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / ih));
    for (let x = 0; x < iw; x++, j += 3) {
      const x0 = Math.min(w - 1, Math.floor((x * w) / iw));
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / iw));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let v = y0; v < y1; v++) {
        for (let u = x0, i = (v * w + x0) * 4; u < x1; u++, i += 4) {
          r += rgba[i];
          g += rgba[i + 1];
          b += rgba[i + 2];
        }
      }
      const s = k / ((x1 - x0) * (y1 - y0));
      out[j] = r * s;
      out[j + 1] = g * s;
      out[j + 2] = b * s;
    }
  }
}
