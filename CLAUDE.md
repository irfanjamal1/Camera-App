# Camera-App

A camera web app for iPhone that runs entirely on the device. Plain ES modules, no framework.
Live at https://irfanjamal1.github.io/Camera-App/ (GitHub Pages serves the root of `main`).
`README.md` is the user-facing description; this file is for whoever works on the code.

## Commands

```
npm ci
npm run build              # src/ -> assets/, index.html, sw.js, version.json, src/checksums.js
python3 test/make-fixtures.py   # once: test images/clip (needs scikit-image, pillow, qrcode, ffmpeg)
npm test                   # unit + end-to-end (headless Chrome with a simulated camera), ~12 min
npm test -- t8 t9          # only some files
```

**Pushing to `main` deploys.** The generated files are committed, so always run `npm run build`
before committing a source change, and commit the result. A rebuild of an unchanged tree is
byte-identical. Never edit `index.html`, `sw.js`, `version.json`, `assets/` or `src/checksums.js` by hand.

Set `CHROME_PATH` if the tests should use a specific Chrome binary.

## Working agreement

- Change only what was asked. Anything else: say so and wait for a yes.
- Keep replies short and exact. No filler.
- It has never been run by us on a real iPhone. Never claim device behaviour as tested; say what
  was simulated and what comes from reading WebKit's source.
- When something is slow or broken on the phone, ask for **Settings > Diagnostics > Copy**. It lists
  the build, camera capabilities, storage state and per-step timings.

## Layout

| Path | What it is |
| --- | --- |
| `src/main.js` | Orchestration: modes, controls, capture, sessions, lifecycle, updates |
| `src/camera.js` | getUserMedia wrapper: serialized queue, zoom/torch/white-balance, time-boxed calls |
| `src/store.js` | Temporary gallery: memory-first, written to IndexedDB behind the scenes |
| `src/gallery.js`, `src/settingsui.js`, `src/dom.js` | Gallery/viewer, settings sheet, small UI helpers |
| `src/frame.js` | Grab/crop/mirror, colour filters as matrices, thumbnails |
| `src/rec.js` | MediaRecorder wrapper, microphone, canvas feed for front-camera video |
| `src/mp4.js`, `src/lapse.js` | WebCodecs + mp4-muxer; time-lapse and slo-mo |
| `src/seg.js` | Person segmentation (TFLite WASM + MediaPipe model), Portrait still, live blur |
| `src/night.js`, `src/pano.js`, `src/motion.js` | Frame stacking, sweep panorama, shift estimation |
| `src/qr.js`, `src/level.js`, `src/sysstill.js` | QR scanner, level, experimental system still path |
| `src/sw.js` | Service worker template (filled in by the build) |
| `src/app.css`, `src/index.html` | Styles (glass theme, then the wide-screen layout, at the end of the file) and page template |
| `vendor/`, `src/vendor/` | TFLite WASM runtime and the segmentation model (checksummed) |
| `test/` | Tests; `mock-camera.js` is the simulated iPhone camera |

## Rules that must not be broken

**Security**
- The CSP in `src/index.html` stays strict: only this origin, no inline script, no `eval`.
- No third-party requests at run time. Libraries are bundled or vendored; add new ones the same way
  and list them in `THIRD-PARTY-NOTICES.md`.
- Build the DOM with `textContent` / `createElement`. QR text, `version.json` and stored settings are
  untrusted input and are validated.
- Downloaded binaries (WASM, model) are verified against `src/checksums.js` before use.

**Storage (`src/store.js`)**
- Capturing never waits for the disk. `store.add()` is synchronous; persistence is write-behind.
- Every disk operation has a time limit. On failure the store runs from memory and recovers later.
- The database is opened **without a version and is never upgraded**. An upgrade waits for every
  other open tab forever; that hung version 2.0. A schema change gets a new database name plus an
  import, like `importLegacy()`.

**Capture pipeline (`src/main.js`, "Darkroom")**
- The shutter is free as soon as the frame is grabbed. Encoding, effects and filing run in
  `darkroom`; at most two full-size photos wait (memory).
- Stopping a recording frees the controls at once; the file is finished in the background.
- No blocking "Saving" overlays. Anything that can stall (camera settings, mic, encoder start,
  encoding) is time-boxed.

**Offline and updates**
- `sw.js` caches only the app's own files and answers only same-origin GETs for them.
  `version.json` always goes to the network.
- Every shipped file feeds the build `rev`. The app compares it with `version.json`, downloads the
  new build in full, and switches only when the user taps "Update ready".

**Performance and style**
- `backdrop-filter` only on small elements floating over the live picture.
- Honour `prefers-reduced-motion` and `prefers-reduced-transparency`.

## What iOS allows (checked against WebKit `safari-7624-branch`)

- Camera capabilities exposed to a page: `zoom`, `torch`, `whiteBalanceMode`, size, frame rate.
  Not exposed: focus, exposure, ISO. So no tap-to-focus and no hardware exposure control.
- `facingMode: environment` gives the virtual multi-lens camera; zoom 0.5-10 switches lenses, 1.0 is
  the main lens. Lens buttons are zoom presets.
- Formats are de-duplicated per frame size, so 30 fps is the usual maximum (sometimes 60); no 120/240.
- `MediaRecorder` writes fragmented MP4; its first data arrives about two seconds in (hence
  `STALL_MS`). Front-camera recordings can come out sideways (WebKit bug 323550), so front video is
  recorded from a canvas.
- `ctx.filter` is off; filters are colour matrices. `BarcodeDetector` is off; jsQR is used.
- In-memory blobs are backed by mapped files in the network process, so long recordings do not pile
  up in RAM.
- A muted or ended camera track after an interruption is normal; see `reviveCamera()`.
- Not possible from a web page: Spatial, Live Photos, ProRAW/HEIF/48 MP, Action mode, writing to
  the photo library (saving goes through the share sheet).

## Tests

`test/t1`-`t10` drive the built app in headless Chrome against `test/mock-camera.js`:

| File | Covers |
| --- | --- |
| `t1` | Photo, aspect, filters, exposure, zoom/lenses, front camera, timer, flash, burst |
| `t2` | Video (rear and front), still while recording, time-lapse, slo-mo |
| `t3` | Portrait, depth, no-person case, Cinematic |
| `t4` | Night, Pano |
| `t5` | QR, gallery/viewer/share, settings, landscape, system-camera import, expiry |
| `t6` | Interruptions and lifecycle, System mode tap, integrity check of downloads |
| `t7` | Still paths at real 12 MP |
| `t8` | Storage that hangs, is slow or drops; slow developing; instant stop; legacy import |
| `t9` | Offline start and use, switching to a new build (rebuilds the tree, then restores it) |
| `t10` | Wide-screen layout (desktop), and that phones do not get it |

Add a check for every behaviour you change, and prove a new test can fail before trusting it.
Passing here means the logic is right in Chrome; it does not prove iPhone behaviour.

## History

- 1.x: single-file page, photo/video with a temporary gallery.
- 2.0: all modes, lenses and settings. Shipped with the storage hang described above.
- 2.1: memory-first store, background developing, time limits, update prompt.
- 2.2: glass theme (styles only).
- 2.3: offline (service worker).

## Ideas discussed, not built

Private vault (passcode + encryption at rest), stamp camera (date/time/GPS/logo burned in),
document scanner to PDF, ID photo with background swap, teleprompter with pause/resume,
save-all and small export, Home Screen icon, long exposure, ultra-wide distortion correction.
