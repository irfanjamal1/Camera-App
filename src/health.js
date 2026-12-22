// Numbers for Settings > Diagnostics that tell how the app does on this phone. Each is taken only when
// somebody looks, or for a few seconds after a capture; nothing here keeps running.

import { sleep, withTimeout } from './util.js';

let gpu = '';

/** Which WebGL the browser gives us. iPhones name every chip "Apple GPU"; the texture limit tells old ones from new ones. */
export function gpuInfo() {
  if (gpu) return gpu; // it does not change while the app runs
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  try {
    let version = 2;
    let gl = canvas.getContext('webgl2');
    if (!gl) {
      version = 1;
      gl = canvas.getContext('webgl');
    }
    if (!gl) return 'no WebGL';
    const named = gl.getExtension('WEBGL_debug_renderer_info');
    const name = gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const size = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext(); // a page may only hold a few of these; do not wait for the garbage collector
    return (gpu = 'webgl' + version + ' ' + name + ' maxTexture=' + size);
  } catch (e) {
    return 'WebGL failed: ' + e.message;
  }
}

/** What the browser says it can encode. Only its word: nothing is encoded here. */
export async function encoderInfo() {
  if (typeof VideoEncoder !== 'function' || !VideoEncoder.isConfigSupported) return 'none (no VideoEncoder)';
  const hd = { width: 1920, height: 1080, bitrate: 12e6, framerate: 30 };
  const uhd = { width: 3840, height: 2160, bitrate: 40e6, framerate: 30 };
  const list = {
    h264: { ...hd, codec: 'avc1.640028' },
    'h264-4k': { ...uhd, codec: 'avc1.640033' },
    hevc: { ...hd, codec: 'hvc1.1.6.L123.B0' },
    'hevc-4k': { ...uhd, codec: 'hvc1.1.6.L153.B0' },
  };
  const said = await Promise.all(
    Object.entries(list).map(async ([name, config]) => {
      try {
        return name + '=' + !!(await withTimeout(VideoEncoder.isConfigSupported(config), 1500, 'Encoder')).supported;
      } catch (e) {
        return name + '=' + (/timed out/.test(e.message) ? 'no answer' : 'error');
      }
    })
  );
  return said.join(' ');
}

/** New camera pictures per second that reach the <video>, counted for a moment. */
export async function viewfinderRate(video, ms = 1000) {
  const played = () => (video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality().totalVideoFrames : 0);
  const seen = []; // [time, number of the picture]
  let on = !!video.requestVideoFrameCallback;
  const look = (now, about) => {
    if (!on) return;
    seen.push([now, about.presentedFrames || seen.length]);
    video.requestVideoFrameCallback(look);
  };
  if (on) video.requestVideoFrameCallback(look);
  const t0 = performance.now();
  const n0 = played();
  await sleep(ms);
  on = false;
  if (seen.length > 1) {
    const [from, to] = [seen[0], seen[seen.length - 1]];
    return ((to[1] - from[1]) * 1000) / (to[0] - from[0]);
  }
  return ((played() - n0) * 1000) / (performance.now() - t0); // no callbacks for a video under a sheet: ask its counter
}

/**
 * The longest time without a new picture on screen after a capture: what taking a photo costs the viewfinder.
 * Watches from the tap until the photo is developed, then stops.
 */
export class StallWatch {
  /** @param {() => boolean} busy is something still being captured or developed? */
  constructor(busy) {
    this.busy = busy;
    this.on = false;
    this.last = []; // the last captures, newest last: 'photo 48'
    // Time in the background is not a stall.
    document.addEventListener('visibilitychange', () => (this.on = false));
  }

  /** @param {string} what name of the capture that starts now */
  run(what) {
    this.until = performance.now() + 1500; // the work starts a moment after the tap
    if (this.on) return;
    this.on = true;
    const began = performance.now();
    let before = began;
    let worst = 0;
    const tick = () => {
      if (!this.on) return;
      const now = performance.now();
      worst = Math.max(worst, now - before);
      before = now;
      if (this.busy()) this.until = now + 500;
      if (now < this.until && now - began < 20000) return requestAnimationFrame(tick);
      this.on = false;
      this.last.push(what + ' ' + Math.round(worst));
      if (this.last.length > 6) this.last.shift();
    };
    requestAnimationFrame(tick);
  }
}
