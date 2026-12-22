// The person model in a thread of its own: finding the outline takes most of a frame's time, and on the
// page it would hold up every tap.
//
// Page -> worker: {t: 'load'}  {t: 'run', id, rgba, w, h}
// Worker -> page: {t: 'ready', w, h}  {t: 'failed', why}  {t: 'mask', id, mask, w, h, rgba}  {t: 'error', id, why}

import { PersonModel } from './person.js';

const why = (e) => String((e && e.message) || e).slice(0, 300);
let model = null;

const handlers = {
  async load() {
    try {
      model = await PersonModel.load(new URL('../', self.location.href).href); // this file lies in assets/
      postMessage({ t: 'ready', w: model.iw, h: model.ih, simd: model.simd, mb: Math.round(model.tfl.HEAPU8.length / 1048576) });
    } catch (e) {
      postMessage({ t: 'failed', why: why(e) });
    }
  },

  run({ id, rgba, w, h }) {
    try {
      const out = model.run(rgba, w, h);
      postMessage({ t: 'mask', id, ...out, rgba }, [out.mask.buffer, rgba.buffer]); // the picture's memory goes back for the next one
    } catch (e) {
      postMessage({ t: 'error', id, why: why(e) });
    }
  },
};

onmessage = ({ data }) => handlers[data.t](data);
