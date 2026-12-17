import { handleWorkspace } from "./backend/local.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleTennisReview } from "./tennis-vision.mjs";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".jpg": "image/jpeg",
  ".wasm": "application/wasm",
};

export function createStudioServer({ dev = false } = {}) {
  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      if (path.startsWith("/api/workspaces/")) return await handleWorkspace(req, res);
      if (path === "/api/tennis-review") return await handleTennisReview(req, res);
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD" });
        return res.end();
      }
      let resource;
      if (path === "/" || path === "/index.html") {
        resource = dev ? "studio.html" : "index.html";
      } else if (/^\/vision-pose\/[a-zA-Z0-9][\w.-]*$/.test(path) || path === "/SOURCES.md") {
        resource = path.slice(1);
      } else if (dev && path === "/node_modules/fflate/esm/browser.js") {
        resource = path.slice(1);
      } else if (dev && /^\/src\/(?:(?:handoff|yl-third)\.js|workspace-(?:store|history)\.js|tennis[\w-]*\.(?:js|css)|assets\/tennis-[\w-]+\.jpg)$/.test(path)) {
        resource = path.slice(1);
      } else {
        res.writeHead(404);
        return res.end();
      }
      const bytes = await readFile(new URL(resource, import.meta.url));
      res.writeHead(200, {
        "Content-Type": types[extname(resource)] ?? "application/octet-stream",
        "Content-Length": bytes.length,
        "Cache-Control": "no-cache",
      });
      res.end(req.method === "HEAD" ? undefined : bytes);
    } catch (error) {
      res.writeHead(error.code === "ENOENT" ? 404 : 500);
      res.end();
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createStudioServer({ dev: process.argv.includes("--dev") });
  server.listen(Number(process.env.PORT ?? 4188), "127.0.0.1", () => {
    console.log("底线制片室 http://127.0.0.1:" + server.address().port);
  });
}
