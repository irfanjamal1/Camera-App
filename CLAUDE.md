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
npm run icons              # only after a change of src/icon.svg: draws the PNG sizes with the installed Chrome
node test/webkit.mjs       # the app in WebKit (one-time download, see the file); not part of npm test
node test/bench.mjs        # before/after measurements of built copies of the app; see the file
```

Most test files take names of parts as arguments (first lines of each file), so two halves can run at the
same time with another `TEST_PORT`. `npm test` itself uses two ports, `TEST_PORT` and the one after it. `t9`
rebuilds the tree: never next to another run in the same folder. A new test file with 12 MP photos or Enhance
goes into `HEAVY` in `test/run.mjs`: two of those side by side can use up the memory of the computer. While the
emulated graphics of headless Chrome is busy, the browser also piles up pictures of a visible preview.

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
| `src/boot.js` | Asks for the camera while the app is still loading (only if the last start got it without a question) |
| `src/camera.js` | getUserMedia wrapper: serialized queue, change of the running camera, zoom/torch/white-balance, time-boxed calls |
| `src/request.js`, `src/freeze.js` | What to ask the camera for in every mode, notes about this phone's camera; the last picture, shown while the camera switches |
| `src/engine.js`, `src/photo/` | Photo engine. Page side: takes frames, decides when the engine is trusted, restarts it. Worker (WebGL2): `burst.js` align and merge, `finish.js` noise, tone, sharpening, `exif.js` capture date, `file.js` the finished file (used by the portrait worker too) |
| `src/store.js` | Temporary gallery: memory-first, written to IndexedDB behind the scenes |
| `src/gallery.js`, `src/viewstage.js` | Gallery and viewer; the picture in the viewer (pinch, pan, double tap, swipe, pull to close) |
| `src/settingsui.js`, `src/health.js`, `src/dom.js` | Settings sheet, numbers for the diagnostics, small UI helpers and layers (focus, inert, Escape) |
| `src/frame.js` | Grab/crop/mirror, colour filters as matrices, thumbnails |
| `src/rec.js`, `src/paint.js` | MediaRecorder wrapper, microphone, canvas feed; front-camera picture via WebGL (2D as a fallback) |
| `src/tidy.js`, `src/rescue.js` | New header for finished recordings (nothing is re-encoded); pieces of a running recording on the disk, brought back after a crash |
| `src/mp4.js`, `src/mp4io.js`, `src/codec.js`, `src/lapse.js` | Own MP4 writer and reader, WebCodecs helpers (self test kept under `cam.h264`); time-lapse and slo-mo |
| `src/enhance.js`, `src/enhanceui.js`, `src/video/` | Enhance for finished videos: the job, the row in the viewer, noise filter, camera path, tone |
| `src/live/` | Live background blur: outline of people in a worker (TFLite WASM + MediaPipe model), picture by WebGL2 (2D as a fallback) |
| `src/subject/`, `src/seg.js` | Portrait of anything in a worker (network as WebGL2 shaders, what stays sharp, lens blur, the tap); the older effect, people only, for iOS 16 and after a failure |
| `src/night.js`, `src/pano.js`, `src/motion.js` | Older Night (without the photo engine), sweep panorama, shift estimation |
| `src/qr.js`, `src/qr-worker.js`, `src/dark.js` | One small look at the picture a second, in a worker: QR codes and brightness; when to offer Night |
| `src/level.js`, `src/sysstill.js` | Level, experimental system still path |
| `src/sw.js` | Service worker template (filled in by the build) |
| `src/manifest.json`, `src/icon.svg`, `src/icon-*.png`, `icons.mjs` | Web app manifest (addresses count from `assets/`), icon and its sizes |
| `src/app.css`, `src/index.html` | Styles (glass theme, then the wide-screen layout, at the end of the file) and page template |
| `vendor/`, `src/vendor/` | TFLite WASM runtime, the person model and the outline network (checksummed) |
| `tools/pack-subject.mjs` | Makes `vendor/models/subject.bin` from Google's file |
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
- A new sheet goes into `LAYERS` in `src/dom.js`; a new large file into `vendorFiles` in `build.mjs`.
- In `noiseLevels()` (`src/photo/burst.js`) the lower limits stay above one rounding step of the camera, or
  frames are left out unnoticed; the upper ones stay below 0.0296, or things that moved are merged in.

## What iOS allows (checked against WebKit `safari-7624-branch`)

- Camera capabilities exposed to a page: `zoom`, `torch`, `whiteBalanceMode`, size, frame rate.
  Not exposed: focus, exposure, ISO. So no tap-to-focus and no hardware exposure control.
- The virtual multi-lens camera has zoom 0.5-10, which switches lenses; 1.0 is the main lens. Lens buttons
  are zoom presets. `facingMode: environment` does not always give it: an iPhone 11 (iOS 26.4) gave the
  ultra-wide lens alone. `bestRear()` in `request.js` chooses; the id is kept under `cam.rear`.
- Formats are de-duplicated per frame size, so 30 fps is the usual maximum (sometimes 60); no 120/240.
- `MediaRecorder` writes fragmented MP4; its first data arrives about two seconds in (hence
  `STALL_MS`). Front-camera recordings can come out sideways (WebKit bug 323550), so front video is
  recorded from a canvas. The recorder should start inside the tap (bug 325916), so the microphone is
  open as long as Video or Cinematic is on the screen.
- Only `texImage2D` from a `<video>` or a `VideoFrame` stays on the graphics processor. Drawing in the
  background, or after memory ran out, is dropped **without an error**: every result is checked before it
  replaces anything (size in the file, a number drawn last, comparison with the plain picture).
- The camera, every canvas and WebGL live in one GPU process. When iOS ends it, all contexts are lost, every canvas turns
  black **without an error** and the camera is muted; after more than two such ends within 30 s WebKit ends the page as well. So
  no black file is stored unless the scene was black (`develop()`), the live blur rests while a portrait is made, and a loss
  during a photo is noted (`stillCounts()` in `request.js`): next time plain frame first and less at once, then without that engine.
- `canvas.toBlob` holds up the page; encoding belongs in a worker (`OffscreenCanvas`, iOS 17).
- The front camera at 4032x3024 can take the page down (bug 321307); see `cam.front.risky` in `request.js`.
- A camera that was off for more than a minute is only reopened without a question inside a finished tap.
- Private tabs refuse Blobs in IndexedDB; `store.js` keeps bytes there. Never store a Blob made of slices.
- iOS 16.2 to 16.7 have no Save Image in the share sheet for photos (bug 255641).
- `ctx.filter` is off; filters are colour matrices. `BarcodeDetector` is off; jsQR is used.
- In-memory blobs are backed by mapped files in the network process, so long recordings do not pile
  up in RAM.
- A muted or ended camera track after an interruption is normal; see `reviveCamera()`.
- Not possible from a web page: Spatial, Live Photos, ProRAW/HEIF/48 MP, Action mode, writing to
  the photo library (saving goes through the share sheet).

## Seen on a real phone

From the owner's diagnostics: iPhone 11 (4 GB), iOS 26.4, version 2.4.0.

- Camera, canvases and WebGL live in one graphics process. Every portrait at 12 MP ended it (`graphics context lost`, `track muted`),
  and what lay in a canvas was gone: a black photo of 189 KB. A JPEG with 4 bytes for each 16x16 block is one single colour.
- Opening a camera takes 600 to 900 ms, changing a running one 380 to 440 ms (once 770). The shutter takes 1 ms, a single
  12 MP frame is stored after 0.4 s. The live blur ran at 19 to 26 pictures a second.

## Tests

`test/t1`-`t22` drive the built app in headless Chrome against `test/mock-camera.js`:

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
| `t11` | Photo engine inside the app: tap, series, switching, engine that dies, lost canvases and contexts, memory, trust |
| `t12` | Gallery and viewer: gestures, keys, new versions of a capture, several at once, share sheet cases, focus |
| `t13` | Enhance: camera path, noisy clips with known truth, lost encoder or graphics context, the row in the viewer |
| `t14` | Photo engine alone: right pictures, noise, moving things, every way it can fail, memory |
| `t15` | Camera: which rear camera, mode change without reopening, early request, camera that hangs, front camera, pinch, battery, system photos |
| `t16` | QR codes in the worker, the banner, the offer of Night |
| `t17` | MP4 writer, tidying, starting, cancelling and leaving a recording, front camera |
| `t18` | Pano with a camera that turns in a hand |
| `t19` | Recordings that survive a crash (the page is really killed) |
| `t20` | Live background blur |
| `t21` | Portrait of anything: choice of subject, tap, live preview, failures, 12 MP |
| `t22` | Settings sheet, names for screen readers, touch areas, diagnostics, icon and manifest |

Add a check for every behaviour you change, and prove a new test can fail before trusting it.
Passing here means the logic is right in Chrome; it does not prove iPhone behaviour.

## History

- 1.x: single-file page, photo/video with a temporary gallery.
- 2.0: all modes, lenses and settings. Shipped with the storage hang described above.
- 2.1: memory-first store, background developing, time limits, update prompt.
- 2.2: glass theme (styles only).
- 2.3: offline (service worker).
- 2.4: photo engine (merged frames), Portrait of anything, Enhance for videos, rescue of cut-off
  recordings, camera that keeps running between the modes, viewer gestures, icon.
- 2.4.1: after the first report from a real iPhone: Portrait with 5 MP, front video with 1080p at most, the rear camera with the
  main lens, no black photo without a word, camera and photo engine back after iOS has ended its graphics process.

## Ideas discussed, not built

Private vault (passcode + encryption at rest), stamp camera (date/time/GPS/logo burned in),
document scanner to PDF, ID photo with background swap, teleprompter with pause/resume,
small export, long exposure, ultra-wide distortion correction.
