# MT02 browser pose inference

Publish this directory as `vision-pose/` beside `index.html`. Preserve all filenames and use ordinary static HTTP(S) hosting. Serve JavaScript as `text/javascript` and WebAssembly as `application/wasm`. The page loads these files on demand from its own origin.

## MediaPipe Tasks Vision

Google's `@mediapipe/tasks-vision` version 0.10.21 is licensed under Apache License 2.0. This distribution includes the unmodified ES module (renamed from `vision_bundle.mjs` to `vision_bundle.js` for static server MIME compatibility), the portable non-SIMD loader, and its WASM binary. The npm tarball was checked against its registry SHA-512 integrity value. [Pinned npm tarball](https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.21.tgz) · [Upstream license](https://github.com/google-ai-edge/mediapipe/blob/v0.10.21/LICENSE) · [License text](./LICENSE)

## Pose Landmarker Lite

Google's BlazePose model bundle, MediaPipe Pose Landmarker Lite float16 version 1, contains the pose detector and landmark detector. The bundled file matches the SHA-256 recorded in the model publisher's Apache-2.0 model repository. [Versioned Google distribution](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task?generation=1682624736756847) · [Model card and license metadata](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite/blob/105f65fd3484e46a25fe517a3722932d4392083c/README.md) · [License text](./LICENSE)

| Distributed file | Bytes | SHA-256 |
| --- | ---: | --- |
| vision_bundle.js | 137735 | 40f4123dfcd75cfa58add046919cc6f52fde66f009ff582997c09ba54c6ba27c |
| vision_wasm_nosimd_internal.js | 204137 | 927def7b465c51b86e4b3060f93646aca4e27121f4b8fc0483786e407ea9cf1f |
| vision_wasm_nosimd_internal.wasm | 9448638 | 3821ea9b1f7fb8c549ef2a064ef5c85750bf375c545a49fd6eea0df44a95f1f4 |
| pose_landmarker_lite.task | 5777746 | 59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a |

## Integration

The project's `pose-worker.js` runs one image through the CPU delegate. The runtime uses a worker with OffscreenCanvas and WebGL for image input. It returns up to six people and maps 17 native landmarks to the shared joint names. Coordinates follow the EXIF-oriented image with the origin at the top left. Confidence is MediaPipe landmark visibility. Off-image points are omitted. The application terminates the worker after each request and sends no photo or detections over the network.
