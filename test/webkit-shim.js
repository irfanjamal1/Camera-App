// Playwright's WebKit for Windows and Linux has the page engine of Safari but no camera pipeline: no MediaStream,
// no WebCodecs, no OffscreenCanvas. This gives the simulated camera (mock-camera.js) enough to run there: a stream
// is a canvas, and wherever the app reads a picture from the viewfinder it reads that canvas.
(() => {
  if (typeof HTMLCanvasElement.prototype.captureStream === 'function') return;

  class Track extends EventTarget {
    kind = 'video';
    enabled = true;
    muted = false;
    readyState = 'live';
    id = Math.random().toString(36).slice(2);
    stop() {
      this.readyState = 'ended';
    }
  }
  class Stream extends EventTarget {
    constructor(canvas) {
      super();
      this.canvas = canvas;
      this.tracks = canvas ? [new Track()] : [];
      this.active = true;
    }
    getTracks() {
      return this.tracks.slice();
    }
    getVideoTracks() {
      return this.tracks.slice();
    }
    getAudioTracks() {
      return [];
    }
  }
  HTMLCanvasElement.prototype.captureStream = function () {
    return new Stream(this);
  };
  if (!window.MediaStream) window.MediaStream = Stream;
  if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: Object.assign(new EventTarget(), { getUserMedia: async () => { throw new Error('no camera'); }, enumerateDevices: async () => [] }) });

  // A viewfinder fed by such a stream reports the canvas as its picture.
  const own = (name) => Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, name) || Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, name);
  const real = Object.fromEntries(['videoWidth', 'videoHeight', 'readyState', 'paused', 'currentTime'].map((n) => [n, own(n)]));
  const from = (v) => (v && v.__stream && v.__stream.canvas) || null;
  const define = (name, get, set) =>
    Object.defineProperty(HTMLVideoElement.prototype, name, {
      configurable: true,
      get() {
        return from(this) ? get.call(this) : real[name].get.call(this);
      },
      set: set || (real[name] && real[name].set),
    });
  define('videoWidth', function () { return from(this).width; });
  define('videoHeight', function () { return from(this).height; });
  define('readyState', () => 4);
  define('paused', () => false);
  define('currentTime', () => performance.now() / 1000);
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get() {
      return this.__stream || null;
    },
    set(s) {
      this.__stream = s;
      if (s) setTimeout(() => ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'resize'].forEach((n) => this.dispatchEvent(new Event(n))), 30);
    },
  });
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    return from(this) ? Promise.resolve() : play.call(this);
  };

  const pick = (x) => from(x) || x;
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
    return draw.call(this, pick(src), ...a);
  };
  const bitmap = window.createImageBitmap;
  window.createImageBitmap = (src, ...a) => bitmap.call(window, pick(src), ...a);
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue;
    for (const name of ['texImage2D', 'texSubImage2D']) {
      const f = C.prototype[name];
      C.prototype[name] = function (...a) {
        return f.apply(this, a.map((x) => (x instanceof HTMLVideoElement ? pick(x) : x)));
      };
    }
  }
})();
