# Camera

A camera web app for iPhone that runs entirely on the device. Open it in Safari and use
**Share → Add to Home Screen** to get a full-screen app.

Live: https://irfanjamal1.github.io/Camera-App/

## Modes

| Mode | How it works |
| --- | --- |
| Photo | Live camera frame (up to 12 MP), JPEG. Flash, timer, 4:3 / 16:9 / 1:1, filters, exposure, burst (hold the shutter), QR codes. |
| Portrait | On-device person segmentation, then background blur with adjustable depth (ƒ/1.4 – ƒ/16). |
| Night | Ten frames at a slow frame rate, aligned and merged to cut noise, then brightened. |
| Pano | Sweep sideways; frames are aligned and stitched strip by strip. |
| Video | 720p / 1080p / 4K, 24 / 30 / 60 fps where the camera offers them, H.264 or HEVC, light, photo while recording. |
| Cinematic | Video with the same live background blur as Portrait (720p). |
| Slo-mo | ½× or ¼× speed. The in-between frames are blended (see Limits). No sound. |
| Time-lapse | One frame every 0.5 – 5 s, played back at 30 fps. |
| System | Opens the iOS capture screen and imports the result, so the shot gets the processing of iOS itself. |

Lenses: the zoom buttons (0.5× / 1× / 2× / 3× / 5×) drive the camera's own zoom, and iOS switches
between the ultra-wide, wide and telephoto lenses by itself. A specific lens can be pinned in Settings.
Also: grid, level, front-camera mirroring, white-balance lock, JPEG quality, pinch to zoom.

## Limits (set by iOS, not by this app)

iOS gives web pages a camera stream and little else, so some things cannot be done from a web app:

- No tap-to-focus and no hardware exposure, ISO or shutter control. Exposure here is applied to the saved picture.
- No 120/240 fps capture, so Slo-mo is frame-blended rather than true high-speed footage.
- Portrait and Cinematic find people (the model is trained on people); depth comes from segmentation, not from a depth sensor.
- Photos are JPEG at up to 12 MP. No HEIF, ProRAW, 48 MP, Live Photos, HDR video or Action mode.
- No Spatial photos/video: they need two cameras at once and a web page gets one.
- Saving to Photos goes through the iOS share sheet (a web app cannot write to the photo library itself).

Use **System** mode when you need the full iOS pipeline for a shot.

## Storage

Captures go to a temporary gallery inside the app (IndexedDB on the device). Anything not saved to
Photos is deleted after 24 hours. Removing the app from the Home Screen removes its gallery too.

Capturing never waits for the disk. A capture is usable (gallery, Save to Photos) the moment it
exists and is written to disk in the background; developing a photo (effects, JPEG encoding) and
finishing a recording also happen in the background, so the shutter is free at once. Every disk
operation is time-boxed: if the database does not answer, captures are kept in memory, the app says
so, and they are written out when the disk answers again. The database is opened without a version
number and never upgraded, because an upgrade waits for every other open tab (that is how 2.0 could
hang). A schema change gets a new database name instead (`src/store.js`).

## Privacy and security

- Photos, video, audio and QR contents are processed and stored on the device only. The app has no
  server, no analytics and no third-party requests.
- A Content-Security-Policy allows scripts, styles and downloads from this site only, and blocks
  requests to any other site, inline script, `eval`, plugins, forms and `<base>`.
- All libraries are bundled into `assets/` or served from `vendor/`; nothing is loaded from a CDN.
  The WebAssembly runtime and the model are checked against SHA-256 values compiled into the script
  before they are used.
- The page refuses to run inside a frame. QR text is shown as text; only `http(s)` links can be opened,
  in a new tab with no opener and no referrer.
- Camera and microphone are stopped when the app goes to the background.

What this does not cover: the page and this repository are public, anyone with the link can use the
app (each person only sees their own captures), and it is served from `irfanjamal1.github.io`, which
is shared with any other GitHub Pages site of the same account (same-origin pages can read each
other's storage). There is no passcode on the in-app gallery.

## Development

```
npm ci
npm run build   # bundles src/ into assets/ and writes index.html
```

`index.html`, `version.json`, `assets/` and `src/checksums.js` are generated; edit the files in `src/` and rebuild.
GitHub Pages serves the repository root (`.nojekyll` turns off Jekyll processing).

| Path | Contents |
| --- | --- |
| `src/` | App source (ES modules), `index.html` template, styles |
| `src/vendor/`, `vendor/tflite/` | TensorFlow Lite WebAssembly runtime (loader + binaries) |
| `vendor/models/` | MediaPipe Selfie Segmentation model |
| `assets/` | Built bundle with content-hashed names |
| `licenses/`, `THIRD-PARTY-NOTICES.md` | Licences of bundled components |
