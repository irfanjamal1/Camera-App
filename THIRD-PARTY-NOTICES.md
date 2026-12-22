# Third-party components

Everything below is shipped inside this repository; nothing is fetched from elsewhere at run time.

| Component | Version | Licence | Where |
| --- | --- | --- | --- |
| [jsQR](https://github.com/cozmo/jsQR) | 1.4.0 | Apache-2.0 (`licenses/Apache-2.0.txt`) | bundled in `assets/` |
| MediaPipe Selfie Segmentation model (Google), from the npm package `@mediapipe/selfie_segmentation` | 0.1.1675465747 | Apache-2.0 | `vendor/models/selfie_segmentation.tflite` |
| MediaPipe [magic touch](https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite) interactive segmenter (Google), model card of 13 March 2023. **Changed here:** the weights were converted from 16-bit floats to 8-bit integers and packed by `tools/pack-subject.mjs` | float32/1 | Apache-2.0 | `vendor/models/subject.bin` |
| TensorFlow Lite WebAssembly runtime with XNNPACK, as distributed in the [Jitsi Meet](https://github.com/jitsi/jitsi-meet) repository (`react/features/stream-effects/virtual-background/vendor/tflite`) | – | Apache-2.0 (Jitsi Meet, TensorFlow); BSD-3-Clause (XNNPACK); MIT (Emscripten runtime) | `vendor/tflite/*.wasm`, `src/vendor/*.js` |
| [esbuild](https://github.com/evanw/esbuild) (build tool only, not shipped) | 0.28.2 | MIT | – |

SHA-256 of the binary files:

```
2f94d03bec242991db8e34be18802dcd136125f036370a76a050c940c4a07498  vendor/tflite/tflite-simd.wasm
23eb7aeab713db51e76559d8ed3dbbd3942d007bd1b06dcd7907b5cd68439b5e  vendor/tflite/tflite.wasm
8d13b7fae74af625c641226813616a2117bd6bca19eb3b75574621fc08557f27  vendor/models/selfie_segmentation.tflite
076ed6102fb3ffc995251a404730da501c684e8a328ef69b2f2d08483d5c0951  vendor/models/subject.bin
```

TensorFlow Lite statically includes further open-source components under permissive licences; they
are listed in the TensorFlow repository (`third_party/`).

## XNNPACK (BSD-3-Clause)

Copyright (c) Facebook, Inc. and its affiliates. All rights reserved.
Copyright 2019 Google LLC

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this list of conditions and
  the following disclaimer.
* Redistributions in binary form must reproduce the above copyright notice, this list of conditions
  and the following disclaimer in the documentation and/or other materials provided with the
  distribution.
* Neither the name of the copyright holder nor the names of its contributors may be used to endorse
  or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF
THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Emscripten runtime (MIT)

Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
