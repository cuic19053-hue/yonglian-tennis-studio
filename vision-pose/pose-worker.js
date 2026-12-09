// Classic worker: the MediaPipe WASM runtime initializes its loader with importScripts.
const jointNames = [
  [0, "nose"], [2, "leftEye"], [5, "rightEye"], [7, "leftEar"], [8, "rightEar"],
  [11, "leftShoulder"], [12, "rightShoulder"], [13, "leftElbow"], [14, "rightElbow"],
  [15, "leftWrist"], [16, "rightWrist"], [23, "leftHip"], [24, "rightHip"],
  [25, "leftKnee"], [26, "rightKnee"], [27, "leftAnkle"], [28, "rightAnkle"],
];

function toPerson(landmarks) {
  const joints = [];
  for (const [index, name] of jointNames) {
    const { x, y, visibility } = landmarks[index];
    // Off-image points cannot be placed on the poster. Preserve low visibility for review.
    if ([x, y, visibility].every(n => Number.isFinite(n) && n >= 0 && n <= 1) && visibility > 0)
      joints.push({ name, x, y, confidence: visibility });
  }
  return { joints };
}

self.onmessage = async ({ data: blob }) => {
  let bitmap, detector;
  let message = "无法解码图片，请使用有效的 JPEG 或 PNG";
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
    if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 16_777_216) {
      self.postMessage({ error: "图片尺寸超过上限" });
      return;
    }
    message = "无法加载浏览器姿态模型，请检查页面资源或手动复核";
    const { PoseLandmarker } = await import("./vision_bundle.js");
    detector = await PoseLandmarker.createFromOptions({
      wasmLoaderPath: new URL("./vision_wasm_nosimd_internal.js", self.location.href).href,
      wasmBinaryPath: new URL("./vision_wasm_nosimd_internal.wasm", self.location.href).href,
    }, {
      baseOptions: { modelAssetPath: "./pose_landmarker_lite.task", delegate: "CPU" },
      runningMode: "IMAGE",
      numPoses: 6,
      outputSegmentationMasks: false,
    });
    message = "当前浏览器无法完成姿态识别，可手动复核";
    const people = detector.detect(bitmap).landmarks.map(toPerson).filter(person => person.joints.length);
    self.postMessage({ people });
  } catch {
    self.postMessage({ error: message });
  } finally {
    bitmap?.close();
    detector?.close();
  }
};
