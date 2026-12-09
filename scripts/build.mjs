import { readFile, writeFile, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = new URL("../", import.meta.url);
const template = await readFile(new URL("studio.html", root), "utf8");
const zipLicense = await readFile(new URL("node_modules/fflate/LICENSE", root), "utf8");
const css = await readFile(new URL("src/tennis.css", root), "utf8");
const [{ output }] = await build({
  root: fileURLToPath(root),
  configFile: false,
  publicDir: false,
  build: {
    write: false,
    lib: { entry: "src/tennis.js", name: "TennisStudio", formats: ["iife"] },
  },
});
const cssTag = '<link rel="stylesheet" href="./src/tennis.css" />';
const jsTag = '<script type="module" src="./src/tennis.js"></script>';
if (!template.includes(cssTag) || !template.includes(jsTag)) {
  throw new Error("制片页面缺少样式或脚本入口。");
}
const js = output.find(item => item.type === "chunk" && item.isEntry).code;
const html = template.replace("</head>", () => "<!-- fflate\n" + zipLicense + "\n-->\n</head>").replace(cssTag, () => "<style>" + css + "</style>")
  .replace(jsTag, () => "<script>" + js.replaceAll("</script", "<\\/script") + "</script>");
const temporary = new URL(".index-" + process.pid + ".tmp", root);
await writeFile(temporary, html);
await rename(temporary, new URL("index.html", root));
console.log("已构建 index.html，浏览器姿态模型位于同目录的 vision-pose/。");
