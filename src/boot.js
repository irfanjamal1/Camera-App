// Asks for the camera while the app itself is still being loaded, so that the first picture comes sooner.
//
// Only if the last start got its camera without a question, so that nobody meets a permission prompt over
// an empty page. camera.js takes the answer over; if nobody comes for it, the camera is let go.

import { load } from './settings.js';
import { QUIET, constraints, noted, streamSpec } from './request.js';

const KEEP_MS = 15000; // the app must have come for it by then

const media = navigator.mediaDevices;
if (window.top === window.self && !document.hidden && media && media.getUserMedia && noted(QUIET)) {
  const state = load();
  const video = constraints({ facing: state.facing, deviceId: state.deviceId, zoom: state.zoom, ...streamSpec(state) });
  const at = performance.now();
  const early = { key: JSON.stringify(video), at, took: 0, stream: media.getUserMedia({ video, audio: false }) };
  early.stream.then(
    () => (early.took = performance.now() - at),
    () => {} // camera.js sees the refusal as if it had asked itself
  );
  const letGo = () => {
    clearTimeout(timer);
    if (window.__early !== early) return;
    window.__early = null;
    early.stream.then((s) => s.getTracks().forEach((t) => t.stop()), () => {});
  };
  const timer = setTimeout(letGo, KEEP_MS);
  addEventListener('pagehide', letGo);
  document.addEventListener('visibilitychange', letGo);
  window.__early = early;
}
