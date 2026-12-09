import { zipSync, strToU8 } from "../node_modules/fflate/esm/browser.js";
import { historyList } from "./workspace-history.js";
import { clamp, frameMetrics, photoPlacement, positionPhoto, defaultFrame, fitPhoto, zoomPhoto, inPoster, sourceOutline } from "./tennis-framing.js";
import { paintPoster, references } from "./tennis-poster.js";
import { names, scenarios, validatePeople, evidenceHints, lowThreshold } from "./tennis-evidence.js";
import { detectTennisPose } from "./tennis-web-pose.js";

import { openWorkspace } from './workspace-store.js';
import { readSession, sessionSchema } from "./tennis-session.js";

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const icons = {
  ball: '<circle cx="12" cy="12" r="11" fill="currentColor" stroke="none"/><path d="M4.5 3.7c6.4 4.4 6.4 12.2 0 16.6M19.5 3.7c-6.4 4.4-6.4 12.2 0 16.6" stroke="#153b32"/>',
  shield: '<path d="m12 2 8 3v6c0 5.4-4.4 9-8 11-3.6-2-8-5.6-8-11V5z"/><path d="m8.5 12 2 2 5-5"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m4 18 5-5 3 2 4-6 5 7"/>',
  frame: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h3m4 8h3"/>',
  sliders: '<path d="M4 6h7m5 0h4M4 12h2m5 0h9M4 18h10m5 0h1"/><circle cx="13.5" cy="6" r="2.3"/><circle cx="8.5" cy="12" r="2.3"/><circle cx="16.5" cy="18" r="2.3"/>',
  scan: '<path d="M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M5 12h14"/><circle cx="12" cy="12" r="3"/>',
};
all("[data-icon]").forEach(el => {
  el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[el.dataset.icon] + '</svg>';
});

const loopback = ["localhost", "[::1]"].includes(location.hostname) || /^127\.\d+\.\d+\.\d+$/.test(location.hostname);
const offline = location.protocol === "file:";
const engineHint = offline ? "离线文件模式 · 可在原片上人工标记，并导出海报与审片记录。"
  : loopback ? "Mac 本机分析照片中的人体关节。球拍、动作技术与发布决定由人工核对。"
  : "浏览器使用 MediaPipe 定位人体关节。球拍、动作技术与发布决定由人工核对。";
$("engine-hint").textContent = engineHint;
const kindLabels = { racket: "球拍", limb: "肢体", technique: "技术动作" };
const decisions = { pending: "待人工审片", pass: "人工已确认", reject: "已退回修改" };
const deliveryStates = {pending:"审片稿", pass:"人工审定稿", reject:"退修稿"};
let packaging = false;
const initialAnalysis = () => ({ status: "idle", engine: null, people: null, message: "" });
let frameOpen = false, drag = null;
let source = null, lastFile = null, loadVersion = 0, loading = false;
let mode = "edit", palette = "court", kind = "racket", analysis = initialAnalysis();
let marks = [], nextId = 1, selected = null, moving = false, keyboardPoint = {x:.5,y:.5};
let decision = "pending", decidedAt = null, controller = null;

function onStatus(message) { $("workspace-status").textContent = message; }
let store;
try {
  store = openWorkspace("tennis-studio", onStatus);
} catch {
  onStatus("工作区不可用，可在本页继续制片。");
}
let saveVersion = 0, initializing = true, connected = false;
const fileRefs = new WeakMap();
const fileCredits = new WeakMap();
const example = new URLSearchParams(location.search).get("example") === "groundstroke" ? "groundstroke" : "serve";

function workspaceNote(message = "", action = "") {
  $("workspace-note").textContent = message;
  $("save-current").textContent = action;
  $("save-current").hidden = !action || !store || offline;
}
function snapshot() {
  return structuredClone({
    schema:sessionSchema,
    photo:{key:source.key, file:source.fileRef, lastModified:source.lastModified},
    credit:$("upload-credit").value,
    poster:{...design(), title:$("event-title").value, framings:source.framings},
    analysis,
    review:{marks, nextId, decision, decidedAt, comment:$("review-comment").value},
    view:{mode, frameOpen, kind, selected, showCrop:$("show-crop").checked, showJoints:$("show-joints").checked},
  });
}
async function saveCurrent(label, explicit = false) {
  const photo = source;
  if (!store || !photo || (photo.holdSave && !explicit)) return;
  photo.pendingLabel = label;
  if (photo.preparing) return;
  if (!connected && !explicit) {
    photo.holdSave = true;
    workspaceNote("工作区尚未连接，当前编辑只在本页可用。", "连接并另存为新版本");
    return;
  }
  const version = ++saveVersion;
  try {
    photo.preparing = true;
    if (!connected) {
      await store.load();
      connected = true;
      if (source !== photo) return;
    }
    if (photo.file && !photo.fileRef) {
      workspaceNote("正在保存原照片…");
      const ref = await store.putFile(photo.file);
      if (!ref?.id) throw new Error("原照片未保存");
      fileRefs.set(photo.file, ref);
      if (source !== photo) return;
      photo.fileRef = ref;
    }
    photo.preparing = false;
    photo.holdSave = false;
    photo.previewRevision = false;
    workspaceNote();
    await store.save(snapshot(), photo.pendingLabel + " · " + (photo.file?.name ?? photo.ref.label));
  } catch {
    if (source !== photo || version !== saveVersion) return;
    photo.holdSave = !connected || Boolean(photo.file && !photo.fileRef);
    workspaceNote(photo.file && !photo.fileRef
      ? "原照片未保存，可继续在本页审片和导出。"
      : "可以在本页继续编辑和导出，或手动重试保存。", "重试保存");
  } finally {
    photo.preparing = false;
  }
}

function saveView() {
  if (!source?.previewRevision) void saveCurrent("调整工作视图");
}
function notice(message = "") {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}
function pressed(el, value) { el.setAttribute("aria-pressed", String(value)); }
function setDecision(value, at = null) {
  decision = value;
  decidedAt = value === "pending" ? null : at ?? new Date().toISOString();
  $("verdict-badge").textContent = decisions[value];
  $("delivery-state").textContent = deliveryStates[value];
  $("delivery-panel").dataset.decision = value;
  $("delivery-message").textContent = "";
}
function activeFrame() { return source.framings[source.format]; }
function selectFormat(format) {
  source.format = format;
  source.metrics = frameMetrics(source.image, format);
  const focus = source.image.naturalWidth >= source.image.naturalHeight ? source.ref?.focus : null;
  const crop = format === "portrait" ? source.ref?.portraitCrop : null;
  source.initialFrame = defaultFrame(source.metrics, crop?.x ?? focus, crop?.y, crop?.zoom);
  source.framings[format] ??= source.initialFrame;
  $("poster").dataset.format = format;
  all("button[data-format]").forEach(button => pressed(button, button.dataset.format === format));
}
function design() {
  const {width, height} = source.metrics.layout;
  return { format:source.format, width, height, palette, framing:activeFrame(), scenario: $("scenario").value, title: $("event-title").value.trim(), date: $("event-date").value };
}
function redraw() { if (source) paintPoster($("poster"), source, design()); }
function changeDesign() { setDecision("pending"); redraw(); void saveCurrent("调整海报"); }
function placement() { return photoPlacement(source.metrics, activeFrame()); }
function updateCoverage() {
  if (!source) return;
  const p = placement(), polygon = sourceOutline(p);
  const path = polygon.length ? polygon.map(({x,y}, i) => (i ? "L" : "M") + x + "," + y).join(" ") + "Z" : "";
  $("crop-edge").setAttribute("d", path);
  $("crop-shade").setAttribute("d", "M0,0 H1 V1 H0 Z " + path);
  $("crop-overlay").toggleAttribute("hidden", !$("show-crop").checked);
  const area = polygon.reduce((sum, a, i) => {
    const b = polygon[(i+1) % polygon.length];
    return sum + a.x*b.y - b.x*a.y;
  }, 0) / 2;
  const percentage = Math.abs(area) * 100;
  const whole = [[0,0],[1,0],[1,1],[0,1]].every(([x,y]) => inPoster({x,y},p));
  const parts = [whole ? "原片完整入画" : "成片保留约 " + Math.min(99,Math.round(percentage)) + "% 原片"];
  let outside = false;
  for (const [label, points] of [["关节",analysis.people?.flatMap(person => person.joints) ?? []],["标记",marks]]) {
    if (!points.length) continue;
    const count = points.filter(point => !inPoster(point, p)).length;
    outside ||= count > 0;
    parts.push(count ? count + " 个" + label + "在画外" : points.length + " 个" + label + "入画");
  }
  $("coverage").textContent = parts.join(" · ");
  $("coverage").dataset.outside = String(outside);
}
function updateFrameControls() {
  const open = frameOpen && mode === "edit" && Boolean(source);
  $("frame-tools").hidden = !open;
  $("adjust-frame").setAttribute("aria-expanded", String(open));
  $("adjust-frame").querySelector("span").textContent = open ? "收起取景" : "调整取景";
  $("poster").classList.toggle("adjusting", open);
  if (!source) return;
  const { metrics } = source, frame = activeFrame(), p = placement();
  const percent = Math.max(0.1,Math.round(frame.zoom * 1000)/10) + "%";
  $("zoom-value").textContent = percent;
  $("frame-zoom").value = 100 * Math.log(frame.zoom / metrics.minZoom) / Math.log(3 / metrics.minZoom);
  $("frame-zoom").setAttribute("aria-valuetext", percent);
  for (const [axis, travel] of [["x",p.travelX], ["y",p.travelY]]) {
    const input = $("frame-" + axis), amount = Math.round(frame[axis]*200 - 100);
    input.value = amount; input.disabled = travel < .01;
    const label = input.disabled ? "贴边" : amount === 0 ? "居中" : (amount > 0 ? "+" : "") + amount;
    $(axis + "-value").textContent = label; input.setAttribute("aria-valuetext", label);
  }
}
function applyFrame(next) {
  if (!source || loading) return;
  const prior = activeFrame();
  if (["x","y","zoom"].every(key => Math.abs(prior[key] - next[key]) < 1e-9)) return;
  $("joint-detail").hidden = true;
  source.framings[source.format] = next; changeDesign(); updateFrameControls(); updateCoverage();
}
function endDrag() {
  if (!drag) return;
  const id = drag.id; drag = null;
  if ($("poster").hasPointerCapture(id)) $("poster").releasePointerCapture(id);
  $("poster").classList.remove("dragging");
}
function drawModes() {
  const review = mode === "review";
  $("edit-tools").hidden = review;
  $("review-tools").hidden = !review;
  $("poster").hidden = review;
  $("proof-frame").hidden = !review;
  $("preview-heading").textContent = review ? "原片审查" : "海报预览";
  $("mask-switch").hidden = !review; updateFrameControls();
  if (source) {
    const {width, height} = source.metrics.layout;
    $("dimension").textContent = review ? "原片 " + source.image.naturalWidth + " × " + source.image.naturalHeight + " PX"
      : width + " × " + height + " PX";
  }
  pressed($("edit-tab"), !review); pressed($("review-tab"), review);

}
function setMode(next) {
  endDrag(); mode = next; drawModes();
  if (next === "review" && source) renderMarks();
  if (next === "edit") $("cursor").hidden = true;
}
function renderCredit() {
  const box = $("asset-credit");
  box.replaceChildren();
  if (!source.ref) { box.textContent = "用户导入的授权照片 · 海报使用原创排版模板"; return; }
  const ref = source.ref;
  function link(label, href) {
    const a = document.createElement("a");
    a.textContent = label; a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; return a;
  }
  box.append("摄影 ",ref.artist," · ",link(ref.license, ref.licenseUrl)," · ",link("作品来源", ref.source)," · 原创海报取景与排版");
}
function renderBusy() {
  const disabled = !source || loading;
  $("photo-upload").disabled = initializing;
  $("candidate").disabled = initializing;
  $("history-toggle").disabled = initializing || !store || offline;
  document.querySelector(".preview-panel").inert = disabled;
  $("review-tools").inert = disabled;
  $("frame-tools").inert = disabled;
  for (const field of $("edit-tools").children) field.inert = disabled && !field.contains($("candidate"));
  $("save-current").disabled = disabled;
  $("adjust-frame").disabled = disabled;
  $("export-poster").disabled = disabled;
  $("export-package").disabled = disabled || packaging;
  $("view-poster").disabled = disabled;
  $("export-review").disabled = disabled;
  $("analyze").disabled = disabled || offline || analysis.status === "running";
  $("pass").disabled = disabled || analysis.status === "running";
  $("reject").disabled = $("pass").disabled;
}

async function fromSnapshot(value) {
  const saved = readSession(value);
  const { key } = saved.photo;
  const file = key === "upload" ? await store.getFile(saved.photo.file) : null;
  if (key === "upload" && !(file instanceof File)) throw new Error("无法读取该版本的原照片。");
  return {key, file, saved};
}

// Decode and validate before replacing the current photo and its review.
async function loadCandidate(read, label = "", fallback = true) {
  const version = ++loadVersion;
  loading = true; endDrag(); renderBusy(); notice("正在读取候选影像…");
  let objectUrl = null;
  try {
    const {key, file = null, saved, hold = ""} = await read();
    if (version !== loadVersion) return false;
    const ref = key === "upload" ? null : references[key];
    if (file) {
      const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      const jpg = head[0] === 255 && head[1] === 216 && head[2] === 255;
      const png = head.join(",") === "137,80,78,71,13,10,26,10";
      if (!jpg && !png) throw new Error("请选择真实的 JPG 或 PNG 照片。");
      objectUrl = URL.createObjectURL(file);
    }
    const url = objectUrl || ref.url;
    const image = new Image();
    image.src = url; await image.decode();
    if (version !== loadVersion) return false;
    const format = saved ? (saved.poster.format ?? "landscape") : (source?.format ?? "landscape");
    const framings = {...saved?.poster.framings};
    if (saved) framings[format] = saved.poster.framing;
    const credit = file ? saved?.credit ?? fileCredits.get(file) ?? "" : "";
    controller?.abort();
    if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
    source = {key, image, ref, file, objectUrl, framings, creditLine:credit.trim(),
      fileRef:saved?.photo.file ?? fileRefs.get(file) ?? null,
      lastModified:saved?.photo.lastModified ?? file?.lastModified ?? null, holdSave:Boolean(hold)};
    selectFormat(format);
    if (file && source.fileRef) fileRefs.set(file, source.fileRef);
    const view = saved?.view;
    frameOpen = view?.frameOpen ?? false;
    $("show-crop").checked = view?.showCrop ?? true;
    $("upload-credit-field").hidden = !file;
    $("upload-credit").value = credit;
    if (file) {
      lastFile = file;
      fileCredits.set(file, credit);
      let option = $("candidate").querySelector('option[value="upload"]');
      if (!option) { option = new Option("导入的照片", "upload"); $("candidate").add(option); }
      option.textContent = "导入 · " + file.name;
    }
    $("candidate").value = key;
    $("event-title").value = saved?.poster.title ?? ref?.title ?? "";
    $("event-date").value = saved?.poster.date ?? "";
    $("scenario").value = saved?.poster.scenario ?? (key === "groundstroke" ? key : "serve");
    $("scenario-hint").textContent = scenarios[$("scenario").value];
    palette = saved?.poster.palette ?? palette;
    all("[data-palette]").forEach(el => pressed(el, el.dataset.palette === palette));
    $("photo-label").textContent = file ? file.name : "实拍样片 · " + ref.label;
    $("source-image").src = url;
    $("proof-photo").style.width = Math.min(100, (image.naturalWidth / image.naturalHeight) / 1.5 * 100) + "%";
    $("proof-photo").style.aspectRatio = image.naturalWidth + " / " + image.naturalHeight;
    analysis = saved?.analysis ?? initialAnalysis();
    if (analysis.status === "running") {
      analysis = {...initialAnalysis(), status:"error", message:"上次姿态分析未完成，可重新分析原片。"};
    }
    marks = saved?.review.marks ?? [];
    nextId = marks.reduce((next, mark) => Math.max(next, mark.id + 1), saved?.review.nextId ?? 1);
    selected = view?.selected ?? null; moving = false; keyboardPoint = {x:.5,y:.5};
    chooseKind(view?.kind ?? kind);
    mode = view?.mode ?? mode;
    $("review-comment").value = saved?.review.comment ?? "";
    $("joint-detail").hidden = true; $("cursor").hidden = true;
    $("show-joints").checked = view?.showJoints ?? true;
    setDecision(saved?.review.decision ?? "pending", saved?.review.decidedAt);
    renderCredit(); renderEvidence(); renderMarks(); redraw(); drawModes(); notice();
    workspaceNote(hold, hold ? "另存当前草稿" : "");
    if (label) void saveCurrent(label);
    return true;
  } catch (error) {
    if (version !== loadVersion) return false;
    const message = error.name === "EncodingError" ? "无法解码该影像，请重新选择 JPG 或 PNG。" : error.message;
    if (!source && fallback) {
      const hold = offline ? "离线文件模式，当前修改只在本页可用。" : "工作区未恢复，当前为演示草稿。" + message;
      await loadCandidate(() => ({key:example, hold}), "", false);
    } else {
      notice(message || "读取制片失败。");
      if (source) $("candidate").value = source.key;
    }
    return false;
  } finally {
    if (objectUrl && source?.objectUrl !== objectUrl) URL.revokeObjectURL(objectUrl);
    if (version === loadVersion) { loading = false; renderBusy(); }
  }
}

function confidenceLabel() { return analysis.engine === "MediaPipe Pose Landmarker Lite" ? "可见度" : "置信度"; }
function renderEvidence() {
  const { status, people, message, engine } = analysis;
  const stateLabels = {idle:"未分析",running:"分析中",error:"分析未完成",done:"已分析"};
  $("analysis-state").textContent = stateLabels[status];
  $("analyze").querySelector("span").textContent = status === "running" ? "正在分析…" : status === "done" ? "重新分析" : "分析原片";
  const box = $("evidence-body");
  box.replaceChildren();
  box.hidden = status === "idle";
  if (status === "done") {
    const total = people.reduce((sum,p) => sum + p.joints.length,0);
    const summary = document.createElement("strong");
    summary.textContent = engine + " · " + people.length + " 人 · " + total + " 个关节点";
    const list = document.createElement("ul");
    for (const hint of evidenceHints(people, $("scenario").value, confidenceLabel())) {
      const li = document.createElement("li"); li.textContent = hint; list.append(li);
    }
    box.append(summary, list);
    if (total) box.append("点击原片圆点查看关节定位分数。黄色数字为人工标记。");
  } else box.textContent = message;
  renderBusy();
}
function pngBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG 编码失败。")), "image/png"));
}
async function inferenceImage(image) {
  const c = document.createElement("canvas");
  const ratio = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
  c.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  c.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  c.getContext("2d").drawImage(image,0,0,c.width,c.height);
  return { blob: await pngBlob(c), width: c.width, height: c.height };
}
async function analyze() {
  if (offline || !source || loading || analysis.status === "running") return;
  const candidate = source, aborter = new AbortController();
  controller = aborter;
  setMode("review"); setDecision("pending"); notice();
  $("joint-detail").hidden = true;
  analysis = { ...initialAnalysis(), status: "running", message: "正在将完整原片编码为正向 PNG…" };
  renderEvidence(); renderMarks(); void saveCurrent("开始姿态分析");
  const progress = message => { if (source === candidate) { analysis.message = message; renderEvidence(); } };
  try {
    const { blob, width, height } = await inferenceImage(candidate.image);
    if (source !== candidate) return;
    let result, engine;
    if (loopback) {
      progress("正在通过 Mac 本机服务定位关节…");
      let response;
      try {
        response = await fetch("/api/tennis-review", {
          method: "POST", headers: { "Content-Type": "image/png" }, body: blob,
          mode: "same-origin", redirect: "error", signal: aborter.signal,
        });
      } catch (error) { if (aborter.signal.aborted) throw error; }
      if (response?.ok && response.headers.get("content-type")?.includes("application/json")) {
        result = await response.json(); engine = "Mac Vision";
      } else if (response && !response.ok && ![404,405,502,503,504].includes(response.status)) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || ("本机分析失败（HTTP " + response.status + "）。"));
      }
    }
    if (!engine) {
      if (source !== candidate) return;
      progress((loopback ? "Mac 服务暂不可用，已切换浏览器。" : "") + "正在加载浏览器本地模型并分析照片，首次加载可能需要片刻…");
      engine = "MediaPipe Pose Landmarker Lite";
      result = await detectTennisPose(blob);
    }
    const people = validatePeople(result);
    if (source !== candidate) return;
    analysis = { status:"done", engine, people, input:{width,height,type:blob.type}, message:"" };
  } catch (error) {
    if (source !== candidate) return;
    analysis = { ...initialAnalysis(), status:"error", message:(error.message || "姿态分析暂不可用。") + " 可继续人工标记或重试。" };
  } finally {
    if (source === candidate) { renderEvidence(); renderMarks(); void saveCurrent("姿态分析结果"); }
  }
}

function chooseKind(value) {
  kind = value;
  all("[data-kind]").forEach(button => pressed(button, button.dataset.kind === kind));
}
function pointButton(point, className, label, click) {
  const button = document.createElement("button");
  button.type = "button"; button.className = "point " + className;
  button.title = label; button.setAttribute("aria-label", label);
  button.style.left = (point.x * 100) + "%"; button.style.top = (point.y * 100) + "%";
  button.addEventListener("click", event => { event.stopPropagation(); click(); });
  return button;
}
function renderMarks() {
  const layer = $("points");
  layer.replaceChildren();
  updateCoverage();
  const p = source && placement();
  const status = point => inPoster(point, p) ? "入画" : "在成片画外";
  $("joint-switch").hidden = !analysis.people?.some(person => person.joints.length);
  layer.classList.toggle("hide-joints", !$("show-joints").checked);
  analysis.people?.forEach((person, index) => person.joints.forEach(joint => {
    const label = "人物 " + (index+1) + " · " + (names[joint.name] ?? joint.name) + " · " + confidenceLabel() + " " + Math.round(joint.confidence*100) + "% · " + status(joint);
    layer.append(pointButton(joint, "joint" + (joint.confidence < lowThreshold ? " low" : "") + (inPoster(joint,p) ? "" : " outside"), label, () => {
      $("joint-detail").textContent = label + " · 原片坐标 (" + joint.x.toFixed(3) + ", " + joint.y.toFixed(3) + ")";
      $("joint-detail").hidden = false;
      $("marker-help").textContent = $("joint-detail").textContent;
    }));
  }));
  marks.forEach(mark => {
    const label = "标记 " + mark.id + " · " + kindLabels[mark.kind] + " · " + status(mark);
    const button = pointButton(mark, "manual" + (inPoster(mark,p) ? "" : " outside") + (mark.id === selected ? " selected" : ""), label, () => {
      selected = mark.id; moving = false; chooseKind(mark.kind); renderMarks(); saveView(); $("marker-note").focus();
    });
    button.textContent = mark.id; layer.append(button);
  });
  const current = marks.find(mark => mark.id === selected);
  $("marker-editor").hidden = !current;
  $("marker-help").textContent = moving ? "点选原片上的新位置。" : "点选原片落点。选择数字可修改、移动或移除标记。";
  if (current) {
    $("marker-name").textContent = "标记 " + current.id + " · " + kindLabels[current.kind] + " · " + status(current) + " (" + current.x.toFixed(3) + ", " + current.y.toFixed(3) + ")";
    $("marker-note").value = current.note;
  }
}
function placeMark(x, y) {
  if (!source || loading || mode !== "review") return;
  if (moving) {
    const marker = marks.find(mark => mark.id === selected);
    if (marker) Object.assign(marker, { x, y });
  } else {
    selected = nextId++;
    marks.push({ id:selected, kind, x, y, note:"" });
  }
  moving = false; setDecision("pending"); renderMarks(); void saveCurrent("更新原片标记");
}
function download(blob, filename) {
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function fileStem() { return (source.file?.name.replace(/\.[^.]+$/, "") || source.key).replace(/[\\/:*?"<>|]/g,"_"); }

$("photo-upload").addEventListener("change", event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) void loadCandidate(() => ({key:"upload", file}), "导入原照片");
});
$("candidate").addEventListener("change", event => {
  const key = event.target.value;
  void loadCandidate(() => ({key, file:key === "upload" ? lastFile : null}), "切换候选照片");
});
for (const next of ["edit","review"]) $(next + "-tab").onclick = () => {
  if (mode !== next) { setMode(next); saveView(); }
};
// Keep controls beside the live canvas on desktop and immediately below it on phones.
const wideLayout = matchMedia("(min-width: 721px)");
function placeFrameTools() {
  const anchor = wideLayout.matches ? $("edit-tools") : $("preview-foot");
  anchor.before($("frame-tools"));
}
placeFrameTools();
wideLayout.addEventListener("change", placeFrameTools);
$("adjust-frame").onclick = () => {
  frameOpen = mode === "review" || !frameOpen;
  setMode("edit"); saveView();
};
all("button[data-format]").forEach(button => button.onclick = () => {
  if (!source || loading || source.format === button.dataset.format) return;
  endDrag();
  selectFormat(button.dataset.format);
  setDecision("pending"); $("joint-detail").hidden = true;
  redraw(); drawModes(); renderMarks();
  void saveCurrent(source.format === "portrait" ? "切换竖版成片" : "切换横版成片");
});
$("show-crop").onchange = () => { updateCoverage(); saveView(); };
$("fit-photo").onclick = () => applyFrame(fitPhoto(source.metrics));
$("fill-photo").onclick = () => applyFrame(zoomPhoto(source.metrics, activeFrame(), 1));
$("reset-frame").onclick = () => applyFrame(source.initialFrame);
$("frame-zoom").oninput = event => {
  const min = source.metrics.minZoom;
  applyFrame(zoomPhoto(source.metrics, activeFrame(), min * (3 / min) ** (event.target.valueAsNumber / 100)));
};
for (const axis of ["x","y"]) $("frame-" + axis).oninput = event => {
  applyFrame({...activeFrame(), [axis]:(event.target.valueAsNumber + 100)/200});
};
$("poster").onpointerdown = event => {
  if (!frameOpen || !source || loading || drag || event.button !== 0) return;
  const canvas = $("poster"), rect = canvas.getBoundingClientRect(), p = placement();
  const posterX = (event.clientX - rect.left) * canvas.width / rect.width;
  const posterY = (event.clientY - rect.top) * canvas.height / rect.height;
  const origin = {x:(posterX-p.left)/p.width, y:(posterY-p.top)/p.height};
  if (origin.x !== clamp(origin.x) || origin.y !== clamp(origin.y) || !inPoster(origin,p)) return;
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add("dragging");
  drag = { id:event.pointerId, startX:event.clientX, startY:event.clientY, placement:p, zoom:activeFrame().zoom };
};
$("poster").onpointermove = event => {
  if (!drag || event.pointerId !== drag.id) return;
  const rect = $("poster").getBoundingClientRect();
  const left = drag.placement.left + (event.clientX-drag.startX) * $("poster").width / rect.width;
  const top = drag.placement.top + (event.clientY-drag.startY) * $("poster").height / rect.height;
  applyFrame(positionPhoto(source.metrics, drag.zoom, left, top));
};
for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
  $("poster").addEventListener(type, event => { if (event.pointerId === drag?.id) endDrag(); });
}
$("analyze").onclick = analyze;
$("show-joints").onchange = () => { renderMarks(); saveView(); };
$("upload-credit").oninput = event => {
  if (!source?.file) return;
  source.creditLine = event.target.value.trim();
  fileCredits.set(source.file, event.target.value);
  changeDesign();
};
$("event-title").oninput = $("event-date").oninput = changeDesign;
$("scenario").onchange = () => {
  $("scenario-hint").textContent = scenarios[$("scenario").value]; changeDesign(); renderEvidence();
};
all("[data-palette]").forEach(button => button.onclick = () => {
  if (palette === button.dataset.palette) return;
  palette = button.dataset.palette;
  all("[data-palette]").forEach(el => pressed(el, el === button)); changeDesign();
});
all("[data-kind]").forEach(button => button.onclick = () => {
  if (kind === button.dataset.kind) return;
  chooseKind(button.dataset.kind);
  const marker = marks.find(mark => mark.id === selected);
  if (marker && marker.kind !== kind) {
    marker.kind = kind;
    setDecision("pending"); renderMarks();
    void saveCurrent("更改标记类型");
  } else saveView();
});
$("proof-photo").onclick = event => {
  const bounds = $("proof-photo").getBoundingClientRect();
  placeMark(Math.max(0, Math.min(1, (event.clientX-bounds.left)/bounds.width)),
    Math.max(0, Math.min(1, (event.clientY-bounds.top)/bounds.height)));
};
$("proof-photo").onkeydown = event => {
  if (event.target !== $("proof-photo")) return;
  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); placeMark(keyboardPoint.x, keyboardPoint.y); return; }
  const step = event.shiftKey ? .05 : .01;
  const delta = {ArrowLeft:[-step,0], ArrowRight:[step,0], ArrowUp:[0,-step], ArrowDown:[0,step]}[event.key];
  if (!delta) return;
  event.preventDefault();
  keyboardPoint.x = Math.min(1, Math.max(0, keyboardPoint.x + delta[0]));
  keyboardPoint.y = Math.min(1, Math.max(0, keyboardPoint.y + delta[1]));
  $("cursor").hidden = false; $("cursor").style.left = keyboardPoint.x*100 + "%"; $("cursor").style.top = keyboardPoint.y*100 + "%";
};
$("proof-photo").onblur = () => { $("cursor").hidden = true; };
$("marker-note").oninput = () => {
  const marker = marks.find(mark => mark.id === selected);
  if (!marker) return;
  marker.note = $("marker-note").value;
  setDecision("pending"); void saveCurrent("修改标记说明");
};
$("move-marker").onclick = () => { moving = true; renderMarks(); $("proof-photo").focus(); };
$("delete-marker").onclick = () => {
  marks = marks.filter(mark => mark.id !== selected); selected = null; moving = false; setDecision("pending"); renderMarks(); void saveCurrent("移除原片标记");
};
$("finish-marker").onclick = () => { selected = null; moving = false; renderMarks(); saveView(); };
$("review-comment").oninput = () => { setDecision("pending"); void saveCurrent("修改审片意见"); };
for (const value of ["pass","reject"]) $(value).onclick = () => {
  if (!source || loading) return;
  setDecision(value); void saveCurrent(decisions[value]);
};

$("view-poster").onclick = () => {
  if (!source || loading) return;
  endDrag();
  const preview = $("poster"), full = $("large-poster");
  full.width = preview.width; full.height = preview.height;
  full.getContext("2d").drawImage(preview, 0, 0);
  full.setAttribute("aria-label", "完整成片 · " + ($("event-title").value.trim() || $("photo-label").textContent));
  $("large-dimension").textContent = full.width + " × " + full.height + " PX";
  $("poster-dialog").showModal();
};
$("export-poster").onclick = async () => {
  try {
    const name = fileStem() + (source.format === "portrait" ? "-4x5" : "");
    download(await pngBlob($("poster")), name + "-poster.png"); notice("海报 PNG 已生成。");
  } catch (error) { notice(error.message); }
};
function reviewRecord() {
  const { ref, image, file } = source;
  return {
    schema:"mt02-tennis-review/v1",
    image:{
      name:file?.name ?? ref.work, width:image.naturalWidth, height:image.naturalHeight,
      origin:file ? "user-upload" : "licensed-reference",
      ...(file ? {bytes:file.size, lastModified:source.lastModified, credit:{statement:source.creditLine}} : {
        credit:{work:ref.work, artist:ref.artist, license:ref.license, licenseUrl:ref.licenseUrl, source:ref.source},
      }),
    },
    coordinates:"Original upright image; normalized x,y; origin at top left",
    poster:{ ...design(), visibleSourcePolygon:sourceOutline(placement()), composition:source.metrics.layout.composition },
    pose:{ ...analysis, hints:analysis.people ? evidenceHints(analysis.people, $("scenario").value, confidenceLabel()) : [] },
    review:{ decision, confirmed:decision === "pass", decidedAt, markers:marks.map(mark => ({...mark, inPoster:inPoster(mark,placement())})), comment:$("review-comment").value },
  };
}
$("export-review").onclick = () => {
  download(new Blob([JSON.stringify(reviewRecord(),null,2)],{ type:"application/json" }),fileStem() + "-review.json");
  notice("审片记录 JSON 已生成。");
};
function deliverySheet(record) {
  const {image, poster, review} = record;
  const credit = image.credit;
  const lines = [
    poster.title || "无标题海报",
    deliveryStates[review.decision] + " · " + poster.width + " × " + poster.height + " px",
    "",
    "活动日期　" + (poster.date || "未填写"),
    "来源影像　" + image.name,
    "摄影与许可　" + (credit.statement || [credit.artist, credit.license].filter(Boolean).join(" · ") || "未填写"),
    ...[credit.source, credit.licenseUrl].filter(Boolean),
    "",
    "人工审片　" + decisions[review.decision],
    "审片时间　" + (review.decidedAt || "尚无决定"),
    "审片意见　" + (review.comment || "未填写"),
    "原片标记　" + review.markers.length + " 处",
  ];
  for (const mark of review.markers) {
    lines.push("#" + mark.id + " " + kindLabels[mark.kind] + " · " + (mark.inPoster ? "成片内" : "成片外") + " · " + (mark.note || "无备注"));
  }
  return lines.join("\n") + "\n";
}
$("export-package").onclick = async () => {
  if (loading || !source || packaging) return;
  packaging = true;
  $("export-package").disabled = true;
  $("delivery-message").textContent = "正在整理交付包…";
  try {
    const record = structuredClone(reviewRecord());
    const {title, width, height} = record.poster;
    const label = deliveryStates[record.review.decision];
    const name = (title || fileStem()).replace(/[\\/:*?"<>|]/g, "_");
    // Capture pixels and metadata from the same edit before yielding to another interaction.
    const png = await pngBlob($("poster"));
    const archive = zipSync({
      [label + ".png"]:new Uint8Array(await png.arrayBuffer()),
      "审片交付单.txt":strToU8(deliverySheet(record)),
      "审片记录.json":strToU8(JSON.stringify(record, null, 2)),
    }, {level:0});
    download(new Blob([archive], {type:"application/zip"}), name + "-" + width + "x" + height + "-" + label + ".zip");
    $("delivery-message").textContent = "已生成" + label + "交付包";
  } catch (error) {
    $("delivery-message").textContent = "生成交付包失败，可重试。" + error.message;
  } finally {
    packaging = false;
    renderBusy();
  }
};
$("save-current").onclick = () => void saveCurrent("保存当前制片", true);

const historyPanel = $("history-panel");
const versionSelect = $("history-list");
const versions = historyList({
  host: historyPanel, select: versionSelect, open: $("open-revision"), message: $("history-status"),
  read: options => store.history(options),
});
$("history-toggle").onclick = () => {
  historyPanel.hidden = !historyPanel.hidden;
  $("history-toggle").setAttribute("aria-expanded", String(!historyPanel.hidden));
  if (historyPanel.hidden) versions.pause();
  else return versions.show();
};
$("open-revision").onclick = async () => {
  const revision = Number(versionSelect.value);
  if (!revision) return;
  const opened = await loadCandidate(async () => fromSnapshot(await store.readRevision(revision)));
  if (opened) {
    source.previewRevision = true;
    workspaceNote("已打开历史版本，继续编辑会保存为新版本。", "设为当前版本");
    $("history-panel").hidden = true;
    $("history-toggle").setAttribute("aria-expanded", "false");
  }
};

void loadCandidate(async () => {
  let saved;
  try {
    saved = store ? await store.load() : null;
    connected = Boolean(store);
  } finally {
    initializing = false;
    renderBusy();
  }
  return saved === null ? {key:example} : fromSnapshot(saved);
});
