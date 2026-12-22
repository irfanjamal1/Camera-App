// Test double for the phone camera, injected before the app loads.
// It behaves like iOS Safari: frames arrive already rotated for a phone held upright, the rear
// camera exposes zoom 0.5-10 and a torch, the front camera does not, and every constraint change
// is recorded so tests can assert on it.
(() => {
  const mock = (window.__mock = {
    portrait: true,
    maxDim: 1280, // scale down requested sizes so software rendering stays fast
    maxFps: 30,
    rearCaps: {
      zoom: { min: 0.5, max: 10 },
      torch: true,
      whiteBalanceMode: ['manual', 'single-shot', 'continuous'],
      width: { min: 1, max: 4032 },
      height: { min: 1, max: 3024 },
      frameRate: { min: 1, max: 60 },
    },
    frontCaps: {
      zoom: { min: 1, max: 5 },
      whiteBalanceMode: ['manual', 'single-shot', 'continuous'],
      width: { min: 1, max: 3840 },
      height: { min: 1, max: 2160 },
      frameRate: { min: 1, max: 30 },
    },
    noCaps: false, // true = behave like a browser without zoom/torch (software zoom path)
    image: null, // ImageBitmap shown by the "camera"
    pan: null, // { image, x, y, speed } : sliding window over a wide image (panorama)
    shake: 0, // random per-frame offset in pixels (hand shake)
    noise: 0, // per-frame sensor noise amplitude (0..255)
    dim: 1, // scene brightness multiplier
    applied: [],
    gum: [],
    tracks: [],
    devices: [
      { kind: 'videoinput', deviceId: 'front-1', label: 'Front Camera', groupId: 'g1' },
      { kind: 'videoinput', deviceId: 'back-triple', label: 'Back Triple Camera', groupId: 'g2' },
      { kind: 'videoinput', deviceId: 'back-uw', label: 'Back Ultra Wide Camera', groupId: 'g2' },
      { kind: 'videoinput', deviceId: 'back-wide', label: 'Back Camera', groupId: 'g2' },
      { kind: 'audioinput', deviceId: 'mic', label: 'iPhone Microphone', groupId: 'g3' },
    ],
    failVideo: null, // set to an Error-like {name, message} to make camera access fail
  });

  const realGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const ideal = (x, d) => (x == null ? d : typeof x === 'object' ? x.exact ?? x.ideal ?? d : x);

  function rng(seed) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  function drawScene(ctx, W, H, st) {
    const z = st.zoom;
    ctx.save();
    ctx.fillStyle = '#20242c';
    ctx.fillRect(0, 0, W, H);
    let ox = 0;
    let oy = 0;
    if (mock.shake) {
      ox = (st.rand() - 0.5) * 2 * mock.shake;
      oy = (st.rand() - 0.5) * 2 * mock.shake;
    }
    if (mock.pan && mock.pan.image) {
      const p = mock.pan;
      const img = p.image;
      // A window H tall (scaled) sliding across the wide image.
      const s = img.height / H;
      const sx = p.x;
      ctx.drawImage(img, sx, (p.y || 0) * s, W * s, img.height, ox, oy, W, H);
    } else if (mock.image) {
      const img = mock.image;
      // cover-fit, then zoom about the centre (zoom < 1 shows the picture smaller, with a border)
      const s = Math.max(W / img.width, H / img.height) * z;
      const dw = img.width * s;
      const dh = img.height * s;
      ctx.drawImage(img, (W - dw) / 2 + ox, (H - dh) / 2 + oy, dw, dh);
    } else {
      // Synthetic, deliberately asymmetric scene (so orientation mistakes are detectable).
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, '#2b5fd9');
      g.addColorStop(1, '#f2a33a');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.translate(W / 2 + ox, H / 2 + oy);
      ctx.scale(z, z);
      ctx.translate(-W / 2, -H / 2);
      ctx.fillStyle = '#e02020';
      ctx.fillRect(W * 0.06, H * 0.05, W * 0.22, H * 0.12); // red block: top-left
      ctx.fillStyle = '#20c040';
      ctx.fillRect(W * 0.7, H * 0.08, W * 0.2, H * 0.2); // green block: top-right
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(W * 0.3, H * 0.72, Math.min(W, H) * 0.12, 0, Math.PI * 2); // white disc: bottom-left
      ctx.fill();
      ctx.fillStyle = '#101010';
      ctx.font = Math.round(H * 0.05) + 'px sans-serif';
      ctx.fillText('F' + st.frame, W * 0.55, H * 0.6);
      // moving bar so consecutive frames differ
      ctx.fillStyle = '#ffe000';
      ctx.fillRect(((st.t / 8) % (W * 0.8)) + W * 0.05, H * 0.9, W * 0.08, H * 0.03);
    }
    ctx.restore();
    if (mock.dim !== 1) {
      ctx.fillStyle = 'rgba(0,0,0,' + (1 - mock.dim) + ')';
      ctx.fillRect(0, 0, W, H);
    }
    if (st.torch) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(0, 0, W, H);
    }
    if (mock.noise) {
      const img = ctx.getImageData(0, 0, W, H);
      const d = img.data;
      const r = st.rand;
      for (let i = 0; i < d.length; i += 4) {
        const n = (r() - 0.5) * 2 * mock.noise;
        d[i] += n;
        d[i + 1] += n;
        d[i + 2] += n;
      }
      ctx.putImageData(img, 0, 0);
    }
  }
  mock.drawScene = drawScene;

  navigator.mediaDevices.getUserMedia = async (c) => {
    mock.gum.push(JSON.parse(JSON.stringify(c)));
    if (!c.video) return realGUM({ audio: true });
    if (mock.failVideo) {
      const e = new Error(mock.failVideo.message || 'denied');
      e.name = mock.failVideo.name;
      throw e;
    }
    const v = c.video === true ? {} : c.video;
    let facing = ideal(v.facingMode, 'user');
    const devId = v.deviceId ? ideal(v.deviceId, '') : '';
    if (devId) {
      const dev = mock.devices.find((d) => d.deviceId === devId);
      if (!dev) {
        const e = new Error('no such device');
        e.name = 'OverconstrainedError';
        throw e;
      }
      facing = devId.startsWith('front') ? 'user' : 'environment';
    }
    const front = facing === 'user';
    const caps = mock.noCaps ? {} : front ? mock.frontCaps : mock.rearCaps;
    let w = ideal(v.width, 640);
    let h = ideal(v.height, 480);
    if (caps.width) {
      // nearest size the "sensor" supports, keeping the requested shape
      const k = Math.min(1, caps.width.max / Math.max(w, h), caps.height.max / Math.min(w, h));
      w = Math.round(w * k);
      h = Math.round(h * k);
    }
    const k = Math.min(1, mock.maxDim / Math.max(w, h));
    w = Math.round((w * k) / 2) * 2;
    h = Math.round((h * k) / 2) * 2;
    let fps = ideal(v.frameRate, 30);
    if (caps.frameRate) fps = Math.min(fps, caps.frameRate.max);
    const cw = mock.portrait ? Math.min(w, h) : Math.max(w, h);
    const ch = mock.portrait ? Math.max(w, h) : Math.min(w, h);

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: !!mock.noise });
    const st = { zoom: 1, torch: false, front, t: 0, frame: 0, fps, rand: rng(1234), wb: 'continuous' };
    const t0 = performance.now();
    let alive = true;
    const draw = () => {
      if (!alive) return;
      st.frame++;
      st.t = performance.now() - t0;
      if (mock.pan && mock.pan.speed) mock.pan.x = Math.max(0, mock.pan.x + (mock.pan.speed * (1000 / Math.min(st.fps, mock.maxFps))) / 1000);
      drawScene(ctx, cw, ch, st);
      setTimeout(draw, 1000 / Math.min(st.fps, mock.maxFps));
    };
    draw();
    const stream = canvas.captureStream(Math.min(fps, mock.maxFps));
    const track = stream.getVideoTracks()[0];
    const id = devId || (front ? 'front-1' : 'back-triple');
    track.getCapabilities = () => JSON.parse(JSON.stringify(caps));
    track.getSettings = () => ({ width: cw, height: ch, frameRate: st.fps, facingMode: facing, deviceId: id, zoom: st.zoom, torch: st.torch, whiteBalanceMode: st.wb });
    track.applyConstraints = async (cc) => {
      mock.applied.push(JSON.parse(JSON.stringify(cc || {})));
      await new Promise((r) => setTimeout(r, 15));
      for (const a of (cc && cc.advanced) || []) {
        if ('zoom' in a) {
          if (!caps.zoom || a.zoom < caps.zoom.min - 1e-6 || a.zoom > caps.zoom.max + 1e-6) {
            const e = new Error('zoom out of range');
            e.name = 'OverconstrainedError';
            throw e;
          }
          st.zoom = a.zoom;
        }
        if ('torch' in a) st.torch = !!a.torch && !!caps.torch;
        if ('whiteBalanceMode' in a) st.wb = a.whiteBalanceMode;
      }
      if (cc && cc.frameRate != null) st.fps = ideal(cc.frameRate, st.fps);
    };
    const realStop = track.stop.bind(track);
    track.stop = () => {
      alive = false;
      realStop();
    };
    try {
      Object.defineProperty(track, 'label', { value: front ? 'Front Camera' : devId === 'back-uw' ? 'Back Ultra Wide Camera' : 'Back Triple Camera', configurable: true });
    } catch {
      /* label stays as is */
    }
    if (mock.bornMuted) Object.defineProperty(track, 'muted', { get: () => true, configurable: true });
    mock.tracks.push({ track, st, canvas });
    mock.current = { track, st, canvas };
    return stream;
  };

  // Interruptions, as iOS delivers them: the stream is muted (and later unmuted), or ended outright.
  mock.bornMuted = false; // true = cameras opened from now on start out interrupted
  mock.mute = (on) => {
    const { track } = mock.current;
    Object.defineProperty(track, 'muted', { get: () => on, configurable: true });
    track.dispatchEvent(new Event(on ? 'mute' : 'unmute'));
  };
  mock.kill = () => {
    const { track } = mock.current;
    track.stop();
    track.dispatchEvent(new Event('ended'));
  };

  navigator.mediaDevices.enumerateDevices = async () => mock.devices.map((d) => ({ ...d }));

  mock.loadImage = async (url) => {
    const res = await fetch(url);
    return createImageBitmap(await res.blob());
  };

  // Report Content-Security-Policy violations to the test.
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    window.__csp.push(e.violatedDirective + ' ' + e.blockedURI);
  });
})();
