let analyzing = false;

export async function detectTennisPose(blob,signal) {
  if (signal?.aborted) throw signal.reason;
  if (!(blob instanceof Blob) || !["image/jpeg", "image/png"].includes(blob.type))
    throw new Error("请使用 JPEG 或 PNG 图片");
  if (!blob.size || blob.size > 8 * 1024 * 1024)
    throw new Error("图片为空或超过 8 MiB");
  if (!["http:", "https:"].includes(location.protocol) || typeof Worker === "undefined")
    throw new Error("当前页面无法运行浏览器姿态识别，可手动复核");
  if (analyzing) throw new Error("姿态识别正忙，请稍后重试");

  const workerURL = new URL("./vision-pose/pose-worker.js", location.href);
  const worker = new Worker(workerURL);
  analyzing = true;
  let timer,cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener("abort",cancel,{once:true});
      timer = setTimeout(() => reject(new Error("浏览器姿态识别超时，请重试")), 120_000);
      worker.onerror = () => reject(new Error("浏览器识别组件无法加载，可手动复核"));
      worker.onmessageerror = () => reject(new Error("无法读取浏览器识别结果，可手动复核"));
      worker.onmessage = ({ data }) => {
        if (Array.isArray(data?.people)) resolve(data);
        else reject(new Error(data?.error || "浏览器姿态识别失败，可手动复核"));
      };
      worker.postMessage(blob);
    });
  } finally {
    signal?.removeEventListener("abort",cancel);
    clearTimeout(timer);
    worker.terminate();
    analyzing = false;
  }
}
