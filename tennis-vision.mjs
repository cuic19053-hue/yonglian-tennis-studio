import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scripts/tennis-vision.swift", import.meta.url));
const maxBytes = 8 * 1024 * 1024;
const signatures = new Map([
  ["image/png", Buffer.from("89504e470d0a1a0a", "hex")],
  ["image/jpeg", Buffer.from("ffd8ff", "hex")],
]);
let busy = false;

class ReviewError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const tooLarge = () => new ReviewError(413, "图片超过 8 MiB");
const unavailable = () => new ReviewError(503, "本机姿态识别暂不可用，可手动复核");

function isLocalRequest(req) {
  const address = req.socket.remoteAddress;
  if (address !== "::1" && !/^(?:::ffff:)?127\./i.test(address)) return false;

  // Check Host as well as the peer to exclude arbitrary domains resolving to loopback.
  const host = req.headers.host;
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host)) return false;
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true; // Non-browser local clients can omit Origin.
  try {
    return origin === new URL(`${req.socket.encrypted ? "https" : "http"}://${host}`).origin;
  } catch {
    return false;
  }
}

function readImage(req, capacity, signal) {
  // Bound allocations even for a chunked upload split into tiny pieces.
  const bytes = Buffer.allocUnsafe(capacity);
  let length = 0;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new ReviewError(408, "图片上传超时")), 15_000);
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      req.off("error", fail);
      req.off("end", onEnd);
      req.off("data", onData);
    }
    function fail(error) {
      cleanup();
      req.pause();
      reject(error);
    }
    function onAbort() {
      fail(signal.reason);
    }
    function onData(chunk) {
      if (chunk.length > capacity - length) return fail(tooLarge());
      chunk.copy(bytes, length);
      length += chunk.length;
    }
    function onEnd() {
      cleanup();
      if (!length) return reject(new ReviewError(400, "图片内容为空"));
      resolve(bytes.subarray(0, length));
    }
    signal.addEventListener("abort", onAbort, { once: true });
    req.once("error", fail);
    req.once("end", onEnd);
    req.on("data", onData);
  });
}

function detect(image, mime, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = execFile("/usr/bin/swift", [script, mime], {
      timeout: 45_000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    }, (error, stdout) => {
      signal.removeEventListener("abort", cancel);
      if (error) {
        if (error.code === 65) return reject(new ReviewError(422, "无法解码图片"));
        if (error.code === 66) return reject(new ReviewError(413, "图片尺寸超过上限"));
        if (error.killed) return reject(new ReviewError(504, "本机姿态识别超时"));
        return reject(unavailable());
      }
      try {
        const result = JSON.parse(stdout);
        if (!Array.isArray(result.people)) throw unavailable();
        resolve(result);
      } catch {
        reject(unavailable());
      }
    });
    const cancel = () => worker.kill("SIGKILL");
    signal.addEventListener("abort", cancel, { once: true });
    // The worker can fail before reading stdin. Report its exit status above.
    worker.stdin.on("error", () => {});
    worker.stdin.end(image);
  });
}

// POST /api/tennis-review with a raw JPEG or PNG. Coordinates use the displayed
// image's top-left origin. An empty people array is a successful recognition.
export async function handleTennisReview(req, res) {
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  let admitted = false;
  res.once("close", disconnect);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      throw new ReviewError(405, "请使用 POST 上传图片");
    }
    if (!isLocalRequest(req)) throw new ReviewError(403, "仅接受本机同源请求");
    const mime = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    const signature = signatures.get(mime);
    if (!signature || (req.headers["content-encoding"] ?? "identity") !== "identity")
      throw new ReviewError(415, "请直接上传 PNG 或 JPEG 图片");
    const length = Number(req.headers["content-length"] ?? maxBytes);
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) throw tooLarge();
    if (process.platform !== "darwin") throw unavailable();
    if (busy) {
      res.setHeader("Retry-After", "1");
      throw new ReviewError(429, "本机姿态识别正忙，请稍后重试");
    }

    busy = admitted = true;
    const image = await readImage(req, length, controller.signal);
    if (!image.subarray(0, signature.length).equals(signature))
      throw new ReviewError(415, "图片内容与声明的格式不符");
    const result = await detect(image, mime, controller.signal);
    if (!res.destroyed) res.end(JSON.stringify(result));
  } catch (error) {
    if (res.destroyed) return;
    if (!req.complete) res.setHeader("Connection", "close");
    const failure = error instanceof ReviewError ? error : unavailable();
    res.statusCode = failure.status;
    res.end(JSON.stringify({ error: failure.message }));
  } finally {
    res.off("close", disconnect);
    if (admitted) busy = false;
  }
}
