# Camera background processing assets

These assets are served by the Axon instance, loaded only when an effect is used.
They are excluded from the app-shell service worker precache because each WASM
binary is about 9 MB. Camera frames are processed in the browser.

- Runtime: `@mediapipe/tasks-vision@0.10.14`, Apache-2.0, copied unchanged from its `wasm/` directory.
- Model: Google MediaPipe Selfie Segmenter, float16, version 1.
  Source: https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite
- Processor: `@livekit/track-processors@0.8.2`, Apache-2.0.

SHA-256:

```
191AC9529AE506EE0BEEFA6B2C945A172DAB9D07D1E802A290A4E4038226658B  selfie_segmenter.tflite
9440CF0CC0CEA21800E31581EC32AEEDCC5FBF9DF4509796BBC7D3F99E52AB9C  vision_wasm_internal.js
F82A8E6C05E08A44CC9F9E7EC5F845935BCBB1B1500EBE8C2F4812FB4E2917DC  vision_wasm_internal.wasm
ABE9B6FBEAF86FCB53A5EDCE3926C82CCB0619E18FED4D9D9CE561EE7F55E054  vision_wasm_nosimd_internal.js
38B61FEAB2FD7934E05CBE9F68BAA308978A5E3B7F85C1913BB8AE89B8EF8B97  vision_wasm_nosimd_internal.wasm
```
