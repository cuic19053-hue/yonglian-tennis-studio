import './yl-third.js'
import './handoff.js'
import { zipSync, strToU8 } from "../node_modules/fflate/esm/browser.js";
import { historyList } from "./workspace-history.js";
import { clamp, frameMetrics, photoPlacement, positionPhoto, defaultFrame, fitPhoto, zoomPhoto, inPoster, sourceOutline, rectangle, protectFrame, safeInset } from "./tennis-framing.js";
import { guideRegions, inspectMarks, kindLabels, regionLabel, protectedPoints } from "./tennis-regions.js";
import { paintPoster, references, typeset } from "./tennis-poster.js";
import { setupChannel } from "./tennis-channel-view.js";
import { printField, visibleText } from "./tennis-copy.js";
import { names, scenarios, validatePeople, evidenceHints, lowThreshold } from "./tennis-evidence.js";
import { detectTennisPose } from "./tennis-web-pose.js";
import { assess, decisions, formatNames, stateLabels, freshEdition, restoredEdition, binding, ruleVersion } from "./tennis-review.js";
import { pairRecord, sha256, verifyPair } from "./tennis-delivery.js";

import { openWorkspace } from './workspace-store.js';
import { readSession, sessionSchema } from "./tennis-session.js";
import { drawIcons, icon } from "./tennis-icons.js";
import { guideView } from "./tennis-guide-view.js";
import { cutSummary, gapLabel, pointTarget } from "./tennis-guides.js";
import { selectionDialog } from "./tennis-selection-view.js";

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
drawIcons();
const guides = guideView($);

const loopback = ["localhost", "[::1]"].includes(location.hostname) || /^127\.\d+\.\d+\.\d+$/.test(location.hostname);
const offline = location.protocol === "file:";
const engineHint = offline ? "离线文件模式 · 可在原片上人工标记，并导出海报与审片记录。"
  : loopback ? "优先用本机 Vision，不可用时用浏览器 MediaPipe。模型只提供人体定位。"
  : "浏览器使用 MediaPipe 定位人体关节。球拍、动作技术与发布决定由人工核对。";
$("engine-hint").textContent = engineHint;
const deliveryStates = {pending:"审片稿", pass:"人工审定稿", reject:"退修稿"};
let packaging = false;
const initialAnalysis = () => ({ status: "idle", engine: null, people: null, message: "" });
let frameOpen = false, drag = null;
let frameGesture = null, rangeOwner = null;
let source = null, lastFile = null, loadVersion = 0, loading = false;
let mode = "edit", palette = "court", kind = "racket", analysis = initialAnalysis();
let marks = [], nextId = 1, selected = null, moving = false, keyboardPoint = {x:.5,y:.5};
let sketch = null, undoFrame = null;
let controller = null, subject = null, editions = {};
let liveDraft = null, verifiedPair = null;
const edition = () => editions[source.format];

function onStatus(message) {
  $("workspace-status").textContent = message;
  $("workspace-status").title = message;
}
let store;
try {
  store = openWorkspace("tennis-studio", onStatus);
} catch {
  onStatus("工作区不可用，可在本页继续制片。");
}
let saveVersion = 0, initializing = true, connected = false;
const fileRefs = new WeakMap();
const fileWrites = new WeakMap();
const fileCredits = new WeakMap();
const sampleDigests = new Map();
async function originalDigest(key,file) {
  if (file) return sha256(file);
  if (!crypto.subtle) return null;
  if (!sampleDigests.has(key)) {
    // The build embeds both JPGs. The dev server serves the same local files.
    // Never follow the credit link or fetch a third-party source.
    const url = new URL(references[key].url);
    if (url.protocol!=="data:" && url.origin!==location.origin) return null;
    const response = await fetch(url,{redirect:"error"});
    if (!response.ok) throw Error("无法读取样片进行核对，请重新载入。");
    sampleDigests.set(key,await sha256(await response.blob()));
  }
  return sampleDigests.get(key);
}
// Keep at most the other built-in samples and the most recent import. Each
// stored draft is shallow and contains only a reference to an uploaded file.
const candidateDrafts = new Map();
const example = new URLSearchParams(location.search).get("example") === "groundstroke" ? "groundstroke" : "serve";

function workspaceNote(message = "", action = "") {
  $("workspace-note").textContent = message;
  $("save-current").textContent = action;
  $("save-current").hidden = !action || !store || offline;
  $("return-live").hidden = !source?.previewRevision || !liveDraft;
}
function snapshot(includeOthers = true) {
  const {decision,decidedAt,comment} = edition();
  const byFormat = Object.fromEntries(Object.entries(editions).map(([format,e]) =>
    [format,{...e,binding:e.binding ?? binding(reviewData(format),e)}]));
  return structuredClone({
    schema:sessionSchema,
    ...(includeOthers ? {others:Object.fromEntries([...candidateDrafts].filter(([key,s])=>
      key!==source.key && (key!=="upload" || s.photo.file?.id)))} : {}),
    photo:{key:source.key, file:source.fileRef, lastModified:source.lastModified},
    credit:$("upload-credit").value,
    poster:{...design(), title:$("event-title").value, framings:source.framings},
    analysis,
    review:{marks, nextId, decision, decidedAt, comment, byFormat, subject,
      scope:$("usage-scope").value, incomplete:$("source-incomplete").checked},
    view:{mode, frameOpen, kind, selected, showCrop:$("show-crop").checked, showJoints:$("show-joints").checked, showRegions:$("show-regions").checked},
  });
}
function restoreCandidates(saved) {
  candidateDrafts.clear();
  for (const key of ["serve","groundstroke","upload"]) {
    const other = saved?.others?.[key];
    if (!other || other.photo?.key!==key || key===saved.photo.key) continue;
    try {
      const {others,...single} = other;
      candidateDrafts.set(key,readSession(single));
    } catch { /* An invalid secondary draft must not prevent the active review opening. */ }
  }
}
function candidateLabels() {
  const picker = $("candidate");
  const queued = candidateDrafts.get("upload");
  $("candidate-unsaved").hidden = !queued || Boolean(queued.photo.file?.id);
  const imported = source.file?.name ?? candidateDrafts.get("upload")?.photo.file?.name ?? lastFile?.name;
  if (imported && !picker.querySelector('option[value="upload"]')) picker.add(new Option("导入照片","upload"));
  const labels = {serve:"发球 · Gulbis",groundstroke:"底线正手 · Murray",upload:"导入 · "+imported};
  for (const option of picker.options) {
    const key = option.value;
    const reviews = key===source.key ? editions : candidateDrafts.get(key)?.review.byFormat;
    const states = Object.entries(formatNames).map(([fmt,name])=>{
      const d = reviews?.[fmt]?.decision;
      return name[0]+(d==="pass" ? "已审" : d==="reject" ? "退修" : "待审");
    });
    const text = labels[key] + (reviews ? "　"+states.join(" / ") : "");
    if (option.textContent!==text) option.textContent=text;
  }
  $("candidate-count").textContent = String([...picker.options].findIndex(option=>option.value===source.key)+1).padStart(2,"0")+
    " / "+String(picker.options.length).padStart(2,"0");
}
function saveOriginal(file) {
  if (!fileWrites.has(file)) {
    const write = store.putFile(file).finally(()=>fileWrites.delete(file));
    fileWrites.set(file,write);
  }
  return fileWrites.get(file);
}
async function saveCurrent(label, explicit = false) {
  // This snapshot already contains the last geometry of any live gesture.
  clearFrameGesture();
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
      const ref = await saveOriginal(photo.file);
      if (!ref?.id) throw new Error("原照片未保存");
      fileRefs.set(photo.file, ref);
      if (source !== photo) {
        // Only attach a late response to the same import. Keep the active
        // candidate and all edits made since the original write started.
        const queued = candidateDrafts.get("upload");
        if (lastFile===photo.file && queued && !queued.photo.file?.id) {
          queued.photo.file = ref;
          candidateLabels();
          if (source.previewRevision && liveDraft) {
            // Finish the already requested save against the live draft.
            // Never persist the older revision that is currently on screen.
            const current = liveDraft.saved;
            if (liveDraft.key==="upload") current.photo.file = ref;
            else current.others.upload = structuredClone(queued);
            await store.save(structuredClone(current),"补存导入候选 · "+photo.file.name);
          } else if (!source.previewRevision) void saveCurrent("补存导入候选");
        }
        return;
      }
      photo.fileRef = ref;
    }
    photo.preparing = false;
    photo.holdSave = false;
    const wasPreview = photo.previewRevision;
    photo.previewRevision = null;
    liveDraft = null;
    workspaceNote();
    if (wasPreview) renderReview();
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
function limitation() {
  return source.limitation || ($("source-incomplete").checked ? "人工指出原片缺少拍框或肢体，请换图。" : "");
}
function reviewData(format) {
  const {ref, file, image} = source;
  return {
    photo:[source.key,source.digest,file?.name,ref?.work,image.naturalWidth,image.naturalHeight],
    poster:{...designFor(format), window:frameMetrics(image,format).layout.window},
    credit:ref ? [ref.artist,ref.license,ref.source,ref.licenseUrl] : source.creditLine,
    scope:$("usage-scope").value.trim(), limitation:limitation(), guides:source.guides, marks,
    analysis,subject,
  };
}
function assessment(format = source.format, current = editions[format]) {
  return assess({analysis,scenario:$("scenario").value,subject,
    placement:photoPlacement(frameMetrics(source.image,format),source.framings[format]),
    guides:source.guides, marks, limitation:limitation(), title:$("event-title").value, credit:source.ref?.artist ?? source.creditLine,
    scope:$("usage-scope").value, edition:current});
}
function invalidate(reason, both = true) {
  if (!source) return;
  for (const [format,e] of Object.entries(editions)) {
    if (!both && format!==source.format) continue;
    const prior = e.decision!=="pending" || e.action || e.rights;
    editions[format] = freshEdition(e.comment,prior ? reason+"，请重新复核。" : e.reason);
  }
  renderReview();
}
function changeReview(update) {
  const e = edition();
  editions[source.format] = {...freshEdition(e.comment),correction:e.correction ?? "",action:e.action,rights:e.rights,...update};
  renderReview();
}
function renderReview() {
  if (!source || !edition()) return;
  const e = edition(), {decision} = e;
  const check = assessment();
  const issue = source.limitation ? "原片缺脚 · 请换图" : limitation() ? "动作不全 · 换图" :
    analysis.status==="error" ? "分析未完成" :
    analysis.status==="done" && !check.pose.persons.length ? "未检出人物" :
    analysis.people?.length>1 && subject==null ? "请选择主体" :
    check.pose.persons[check.pose.selected]?.count===0 ? "无关节数据" :
    source.file && !visibleText(source.creditLine) ? "缺少署名" :
    printField("title",$("event-title").value).issue ? "标题待修改" :
    source.file && printField("credit",source.creditLine).issue ? "署名待修改" : "";
  $("critical").hidden = !issue;
  $("critical").textContent = issue;
  for (const [key,id] of [["title","event-title"],["credit","upload-credit"]]) {
    const field = printField(key,$(id).value);
    const hint = $(key+"-count");
    hint.textContent = field.issue || (key==="credit" && !field.count ? "审定前填写 · " : "")+field.count+" / "+field.limit+" 字";
    hint.dataset.issue = String(Boolean(field.issue));
    $(id).setAttribute("aria-invalid",hint.dataset.issue);
  }
  const busy = !source || loading || analysis.status==="running" || Boolean(sketch || moving);
  $("open-selection").disabled = busy || Boolean(source.previewRevision);
  $("open-channel").disabled = busy || Boolean(source.previewRevision);
  $("open-selection").title = source.previewRevision ? "返回当前稿后再选片" : busy ? "请先完成当前操作" : "按横竖版取景比较候选";
  $("pass").disabled = busy || !check.ready || decision==="pass";
  $("reject").disabled = busy || decision==="reject";
  $("check-action").checked = e.action;
  $("check-rights").checked = e.rights;
  $("rights-state").textContent = e.rights ? "已人工核对本版用途与许可" : "用途许可待人工核对";
  $("correction-field").hidden = !check.pose.persons[check.pose.selected]?.outside.length;
  if ($("pose-correction").value !== e.correction) $("pose-correction").value = e.correction ?? "";
  if ($("review-comment").value !== e.comment) $("review-comment").value = e.comment;
  $("check-title").textContent = formatNames[source.format]+"复核";
  $("check-status").textContent = decision!=="pending" ? decisions[decision] :
    sketch || moving ? "请完成或取消标记操作" :
    check.blockers.length ? "还需处理 "+check.blockers.length+" 项" :
    check.checks.length ? "待人工核对 · "+check.checks.join("、") : "已完成复核，请确认本版决定";
  $("check-status").parentElement.dataset.ready = String(check.ready && decision!=="reject");
  for (const [id,values] of [["blockers",check.blockers],["warnings",check.warnings]]) {
    $(id).replaceChildren(...values.map(text=>{ const li=document.createElement("li"); li.textContent=text; return li; }));
  }
  const action = nextAction(check);
  $("fix-next").hidden = !action;
  $("fix-next").textContent = action?.[0] ?? "";
  $("fix-next").onclick = action?.[1] ?? null;
  $("verdict-badge").textContent = decisions[decision];
  $("verdict-badge").dataset.state = decision;
  $("delivery-state").textContent = (source.previewRevision ? "历史 #"+source.previewRevision+" · " : "")+deliveryStates[decision];
  $("delivery-panel").dataset.decision = decision;
  if (!packaging && $("poster").dataset.edition!==e.id) $("delivery-message").textContent = "";
  if ($("poster").dataset.edition!==e.id) redraw();
  updateExports();
  $("edition-id").textContent = formatNames[source.format]+" · "+e.id;
  $("delivery-summary").textContent = decision==="pass" ? "已逐版核对动作、标题与署名。用途为"+$("usage-scope").value.trim() :
    [e.reason,decision==="reject" && e.comment.trim(),check.blockers[0] || (check.checks.length ? "仍需核对"+check.checks.join("、") : "请确认本版决定")].filter(Boolean).join(" ");
  if (source.previewRevision) $("delivery-summary").prepend("历史记录，仅供追溯。请返回当前稿核对决定。");
  for (const fmt of Object.keys(formatNames)) {
    const state = editions[fmt]?.decision ?? "pending";
    $("state-"+fmt).textContent = {pending:"待审",pass:"已审定",reject:"退修"}[state];
    $("state-"+fmt).dataset.state = state;
  }
  candidateLabels();
  showPairStatus();
}
function nextAction(check) {
  if (analysis.status==="running") return ["取消分析",cancelAnalysis];
  if (limitation()) return ["更换候选影像",()=>{ setMode("edit"); $("candidate").focus(); }];
  if ($("title-count").dataset.issue==="true") return ["修改标题",()=>{ setMode("edit"); $("event-title").focus(); }];
  if (!source.ref && $("credit-count").dataset.issue==="true") return ["修改署名",()=>$("upload-credit").focus()];
  if (check.regions.some(r=>r.status!=="inside") || marks.some(m=>!inPoster(m,placement())))
    return ["保留动作范围",()=>$("protect-frame").click()];
  if (!check.regions.some(r=>r.kind==="racket")) return ["框选拍框",()=>{
    selected=null; chooseKind("racket"); sketch=null; drawBox(null);
  }];
  if (["idle","error"].includes(analysis.status) && !offline) return ["分析原片",analyze];
  if (analysis.people?.length>1 && subject===null) return ["选择动作主体",()=>$("subject").focus()];
  if (!source.ref && !source.creditLine) return ["填写署名",()=>$("upload-credit").focus()];
  if (!visibleText($("usage-scope").value)) return ["填写用途",()=>$("usage-scope").focus()];
  if (analysis.status==="done" && !check.pose.persons.length) return ["重新分析",analyze];
}
function activeFrame() { return source.framings[source.format]; }
function initialCrop(image, ref, format) {
  const focus = image.naturalWidth >= image.naturalHeight ? ref?.focus : null;
  const crop = format === "portrait" ? ref?.portraitCrop : null;
  return defaultFrame(frameMetrics(image,format),crop?.x ?? focus,crop?.y,crop?.zoom);
}
function selectFormat(format) {
  undoFrame = null; sketch = null; moving = false;
  source.format = format;
  source.metrics = frameMetrics(source.image, format);
  source.initialFrame = initialCrop(source.image,source.ref,format);
  source.framings[format] ??= source.initialFrame;
  editions[format] ??= freshEdition();
  $("poster").dataset.format = format;
  const {width,height} = source.metrics.layout;
  $("poster-frame").style.setProperty("--ratio",width/height);
  document.querySelector(".workspace").dataset.format = format;
  all("button[data-format]").forEach(button => pressed(button, button.dataset.format === format));
}
function designFor(format) {
  const {width, height} = frameMetrics(source.image,format).layout;
  const title = $("event-title").value.trim();
  return { format, width, height, palette, framing:source.framings[format], scenario: $("scenario").value, title,
    date: $("event-date").value, typesetting:typeset(format,title,source.ref ? null : source.creditLine) };
}
function design() { return designFor(source.format); }
function redraw() {
  if (!source || !edition()) return;
  const layout = design();
  paintPoster($("poster"),source,layout,edition());
  // Proof the actual printed lines, including any placeholders, outside the raster.
  const {titleLines,creditLines} = layout.typesetting;
  const title = titleLines.join("\n") || "未印赛事标题";
  const credit = creditLines?.join("\n") ?? "";
  if ($("print-title").textContent!==title) $("print-title").textContent = title;
  if ($("print-credit").textContent!==credit) $("print-credit").textContent = credit;
  $("poster").dataset.edition = edition().id;
}
function changeDesign(reason = "版面已改", both = true) { invalidate(reason,both); void saveCurrent(reason); }
function placement() { return photoPlacement(source.metrics, activeFrame()); }
function regionBox({left,top,right,bottom}, style) {
  const el = document.createElement("div");
  el.className = "region " + style;
  Object.assign(el.style, {left:left*100+"%", top:top*100+"%", width:(right-left)*100+"%", height:(bottom-top)*100+"%"});
  return el;
}
function renderSketch(end) {
  $("regions").querySelector(".sketch")?.remove();
  if (sketch?.start) $("regions").append(regionBox(rectangle(sketch.start,end ?? sketch.start),"sketch"));
}
function subjectJoints() {
  return analysis.people?.[analysis.people.length === 1 ? 0 : subject]?.joints ?? [];
}
function protectionPoints() { return protectedPoints(source.guides,marks,subjectJoints()); }
function renderRegions(p) {
  const {regions, cut, near, outside} = inspectMarks(source.guides,marks,p);
  $("regions").hidden = !$("show-regions").checked && !sketch;
  $("regions").replaceChildren();
  $("region-list").replaceChildren();
  for (const r of regions) {
    const style = [r.origin==="sample-manual" ? "reference" : "",r.status!=="inside" ? "cut" : "",r.markerId===selected ? "selected" : ""];
    $("regions").append(regionBox(r.bounds, style.join(" ")));
    const li = document.createElement("li");
    li.textContent = regionLabel(r);
    if (r.status !== "inside") li.className = "cut";
    $("region-list").append(li);
  }
  $("region-legend").textContent = source.guides.length ? "虚线为样片人工参考，实线为本人标记" : "实线为本人框选，数字为中心或单点";
  $("region-details").hidden = !regions.length;
  $("region-details").querySelector("summary").textContent = "逐框留白 · " + regions.length + " 处（按成片像素）";
  const joints = subjectJoints();
  const lost = joints.filter(j=>!inPoster(j,p));
  const low = joints.filter(j=>j.confidence<lowThreshold);
  const marker = outside.find(m=>!m.bounds);
  const alert = cut[0] ?? near[0];
  const diagnosis = cut.length ? cutSummary(cut[0],cut.length) :
    marker ? "标记 #"+marker.id+" · "+gapLabel(pointTarget(marker,p))+"，请调整取景" :
    lost.length ? "主体关节定位在画外 · 请复核"+lost.map(j=>names[j.name] ?? j.name).slice(0,3).join("、") :
    near.length ? regionLabel(near[0])+" · 留白不足 "+safeInset+" px" :
    low.length ? "模型定位低分 · 请复核"+low.slice(0,3).map(j=>names[j.name] ?? j.name).join("、") :
    !regions.length ? "请在原片框选拍框 · 单点不能证明完整入画" :
    analysis.status==="idle" ? "已标范围在画内 · 原片未分析，请核对拍框和手脚" :
    "已标范围在画内 · 仍需核对动作与许可";
  if ($("region-summary").textContent!==diagnosis) $("region-summary").textContent=diagnosis;
  const warning = String(Boolean(alert || outside.length || lost.length || low.length));
  if ($("frame-check").dataset.alert!==warning) {
    $("frame-check").dataset.alert=warning;
    $("frame-check").querySelector("i").innerHTML=icon(warning==="true"?"alert":"frame");
  }
  const protectable=protectionPoints().length>0;
  guides.render({p,image:source.image,regions,marks,selected,joints,showJoints:$("show-joints").checked,
    showRegions:$("show-regions").checked,scoreLabel:confidenceLabel(),formatName:formatNames[source.format],
    protectable:protectable && !sketch && !moving});
  $("source-limit").hidden = !limitation();
  $("source-limit").textContent = limitation();
  $("protect-frame").hidden = !protectable;
  $("protect-frame").title = "优先平移，必要时缩小。保护标记和主体非低分关节，预留 " + safeInset + " px";
  $("undo-frame").disabled = !undoFrame;
  const drawing = Boolean(sketch);
  $("proof-photo").classList.toggle("drawing",drawing || moving);
  pressed($("start-box"),drawing);
  $("start-box").textContent = drawing ? "取消框选" : "框选" + kindLabels[kind];
  $("draw-help").textContent = drawing ? (sketch.start ? "再点对角完成框选。Esc 取消。" : "点选范围的一个角，再点对角。可用方向键和回车。") : "";
  renderSketch();
}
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
  if (analysis.people?.length>1) parts.push(subject===null ? "多人 · 待选主体" : "主体为人物 "+(subject+1));
  for (const [label, points] of [["关节",subjectJoints()],["标记点",marks.filter(m=>!m.bounds)],["标记中心",marks.filter(m=>m.bounds)]]) {
    if (!points.length) continue;
    const count = points.filter(point => !inPoster(point, p)).length;
    outside ||= count > 0;
    parts.push(count ? count + " 个" + label + "在画外" : points.length + " 个" + label + "入画");
  }
  $("coverage").textContent = parts.join(" · ");
  $("coverage").dataset.outside = String(outside);
  renderRegions(p);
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
  $("zoom-out").disabled = frame.zoom <= metrics.minZoom+1e-8;
  $("zoom-in").disabled = frame.zoom >= 3-1e-8;
  for (const [axis, travel] of [["x",p.travelX], ["y",p.travelY]]) {
    const input = $("frame-" + axis), amount = Math.round(frame[axis]*200 - 100);
    input.value = amount; input.disabled = travel < .01;
    const label = input.disabled ? "贴边" : amount === 0 ? "居中" : (amount > 0 ? "+" : "") + amount;
    $(axis + "-value").textContent = label; input.setAttribute("aria-valuetext", label);
  }
}
function clearFrameGesture() {
  clearTimeout(frameGesture?.timer);
  frameGesture = null;
}
function finishFrameGesture() {
  if (!frameGesture) return;
  if (undoFrame && sameFrame(undoFrame,activeFrame())) {
    undoFrame=null;
    $("undo-frame").disabled=true;
  }
  void saveCurrent("取景已改");
}
function sameFrame(a,b) {
  return ["x","y","zoom"].every(key=>Math.abs(a[key]-b[key])<1e-9);
}
function applyFrame(next, {continuous=false,undo=false} = {}) {
  if (!source || loading) return;
  const prior = activeFrame();
  if (sameFrame(prior,next)) return;
  if (!continuous) finishFrameGesture();
  if (!frameGesture) {
    undoFrame = undo ? null : prior;
    if (continuous && connected && !source.holdSave) onStatus("取景中…");
  }
  $("joint-detail").hidden = true;
  notice();
  source.framings[source.format] = next;
  invalidate("取景已改",false);
  updateFrameControls();
  renderMarks({review:false});
  if (continuous) {
    clearFrameGesture();
    frameGesture = {timer:drag || rangeOwner ? null : setTimeout(finishFrameGesture,320)};
  } else void saveCurrent("取景已改");
}
function endDrag() {
  rangeOwner = null;
  finishFrameGesture();
  if (!drag) return;
  const id = drag.id; drag = null;
  if ($("poster").hasPointerCapture(id)) $("poster").releasePointerCapture(id);
  $("poster").classList.remove("dragging");
}
function drawModes() {
  const review = mode === "review";
  $("edit-tools").hidden = review;
  $("review-tools").hidden = !review;
  const main = review ? $("proof-frame") : $("poster-frame");
  const compare = review ? $("poster-frame") : $("proof-frame");
  if (main.parentElement!==$("main-slot")) {
    $("main-slot").append(main);
    $("compare-slot").append(compare);
    document.querySelector(".inspector").scrollTop=0;
  }
  document.querySelector(".workspace").dataset.mode = mode;
  $("preview-heading").textContent = review ? "原片审查" : "海报预览";
  $("compare-label").textContent = review ? "成片对照" : "原片对照";
  const swapLabel = review ? "放大成片" : "放大原片";
  $("swap-focus").title = swapLabel;
  $("swap-focus").setAttribute("aria-label",swapLabel);
  $("zoom-control").hidden = review;
  $("mask-switch").hidden = !review; updateFrameControls();
  $("region-tools").hidden = !review;
  if (source) {
    const {width, height} = source.metrics.layout;
    const original = source.image.naturalWidth+" × "+source.image.naturalHeight;
    const actual = width+" × "+height;
    $("dimension").textContent = (review ? original : actual)+" PX";
    $("compare-size").textContent = review ? actual : original;
    $("main-slot").style.setProperty("--main-ratio",review ? source.image.naturalWidth/source.image.naturalHeight : width/height);
    $("compare-slot").style.setProperty("--thumb-ratio",review ? width/height : source.image.naturalWidth/source.image.naturalHeight);
    $("drag-help").querySelector("span").textContent = review ? "点按标记 · 回车落点" : "拖动照片平移 · 方向键微调";
    $("guide-key").querySelector("span").textContent = review ? "成片可见区" : "安全线";
    $("guide-key").querySelector("b").textContent = review ? "" : safeInset+" px";
    $("guide-key").classList.toggle("off",review ? !$("show-crop").checked : $("poster-layer").hidden);
  }
  pressed($("edit-tab"), !review); pressed($("review-tab"), review);

}
function setMode(next) {
  endDrag(); sketch = null; moving = false; mode = next; drawModes();
  if (next === "review" && source) renderMarks();
  if (next === "edit") { $("cursor").hidden = true; updateCoverage(); renderReview(); }
}
function renderCredit() {
  const box = $("asset-credit");
  box.replaceChildren();
  box.hidden = !source.ref;
  $("edit-credit").hidden = Boolean(source.ref);
  if (!source.ref) return;
  const ref = source.ref;
  function link(label, href) {
    const a = document.createElement("a");
    a.textContent = label; a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; return a;
  }
  const note=document.createElement("span");
  note.className = "credit-note";
  note.textContent = " · 原创海报取景与排版";
  box.append("摄影 ",ref.artist," · ",link(ref.license, ref.licenseUrl)," · ",link("作品来源", ref.source),note);
}
function updateExports() {
  const blocked = !source || loading || Boolean(sketch || moving);
  const waiting = Object.keys(formatNames).filter(f=>editions[f]?.decision!=="pass");
  $("export-poster").disabled = blocked;
  $("export-package").disabled = blocked || packaging;
  $("export-review").disabled = blocked;
  $("export-both").disabled = blocked || packaging || Boolean(waiting.length);
  $("both-hint").textContent = sketch || moving ? "请先完成或取消标记。" :
    waiting.length ? waiting.map(f=>formatNames[f]).join("、")+"尚未审定，单版可独立交付。" : "两版均已审定，包内按版式分文件夹。";
}
function renderBusy() {
  const disabled = !source || loading;
  document.querySelector(".workspace").toggleAttribute("data-empty",!source);
  $("empty-stage").hidden = Boolean(source);
  $("retry-source").hidden = Boolean(source) || loading;
  if (!source) {
    $("photo-label").textContent = loading ? "正在载入原片…" : "原片未载入";
    $("empty-stage").querySelector("span").textContent = loading ? "正在载入原片…" : "未能载入影像，可重试、换图或导入授权照片。";
  }
  document.querySelector(".preview-panel").setAttribute("aria-busy",String(loading));
  $("photo-upload").disabled = initializing;
  $("candidate").disabled = initializing;
  $("open-selection").disabled = disabled;
  $("open-channel").disabled = disabled || Boolean(source?.previewRevision);
  $("history-toggle").disabled = initializing || !store || offline;
  // The empty stage remains accessible for retry while only editing is disabled.
  document.querySelector(".preview-actions").inert = disabled;
  document.querySelector(".dock").inert = disabled;
  $("poster-frame").inert = disabled;
  $("proof-frame").inert = disabled;
  document.querySelector(".tabs").inert = disabled;
  document.querySelector(".compare-panel").inert = disabled;
  document.querySelector(".inspection").inert = disabled;
  $("review-tools").inert = disabled;
  $("frame-tools").inert = disabled;
  $("edit-tools").inert = disabled;
  $("save-current").disabled = disabled;
  $("return-live").disabled = disabled;
  $("adjust-frame").disabled = disabled;
  $("view-poster").disabled = disabled;
  updateExports();
  $("analyze").disabled = disabled || offline;
  renderReview();
}

async function fromSnapshot(value) {
  const saved = readSession(value);
  const { key } = saved.photo;
  const file = key === "upload" ? await store.getFile(saved.photo.file) : null;
  if (key === "upload" && !(file instanceof File)) throw new Error("无法读取该版本的原照片。");
  return {key, file, saved};
}

const missingOriginal = (key,digest) => key==="groundstroke" || digest==="d540d347e35f28d94a54e2faf5d5cf0cbffc2e5c1d5eb32490c3bf4b8739bd20";

// Decode and validate before replacing the current photo and its review.
async function loadCandidate(read, label = "", fallback = true) {
  const version = ++loadVersion;
  loading = true; endDrag(); renderBusy(); notice("正在读取候选影像…");
  let objectUrl = null;
  try {
    const {key, file = null, saved, hold = "", previewRevision = null} = await read();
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
    const digest = await originalDigest(key,file);
    const missingFeet = missingOriginal(key,digest);
    if (version !== loadVersion) return false;
    const format = saved ? (saved.poster.format ?? "landscape") : (source?.format ?? "landscape");
    const framings = {...saved?.poster.framings};
    if (saved) framings[format] = saved.poster.framing;
    const credit = file ? saved?.credit ?? fileCredits.get(file) ?? "" : "";
    if (!source) restoreCandidates(saved);
    // A historical preview is not one of the live candidates. Preserve the
    // current photo even if its older revision has exactly the same key.
    if (source && (source.key!==key || previewRevision) && !source.previewRevision)
      candidateDrafts.set(source.key,snapshot(false));
    if (!previewRevision) candidateDrafts.delete(key);
    controller?.abort();
    if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
    source = {key, image, ref, file, objectUrl, framings, creditLine:credit.trim(),digest,previewRevision,
      guides:guideRegions(key), limitation:missingFeet ? "原片已缺脚部，请换图。调整取景无法补回，限待审或退修。" : "",
      fileRef:saved?.photo.file ?? fileRefs.get(file) ?? null,
      lastModified:saved?.photo.lastModified ?? file?.lastModified ?? null, holdSave:Boolean(hold)};
    editions = {};
    selectFormat(format);
    if (file && source.fileRef) fileRefs.set(file, source.fileRef);
    const view = saved?.view;
    frameOpen = view?.frameOpen ?? false;
    $("show-crop").checked = view?.showCrop ?? true;
    $("show-regions").checked = view?.showRegions ?? true;
    $("upload-credit-field").hidden = !file;
    $("upload-credit").value = credit;
    $("usage-scope").value = saved?.review.scope ?? (ref ? "仅本机审片演示" : "");
    $("source-incomplete").checked = missingFeet || Boolean(saved?.review.incomplete);
    $("source-incomplete").disabled = missingFeet;
    if (file && !previewRevision) {
      lastFile = file;
      fileCredits.set(file, credit);
    }
    candidateLabels();
    $("candidate").value = key;
    $("event-title").value = saved?.poster.title ?? ref?.title ?? "";
    $("event-date").value = saved?.poster.date ?? "";
    $("scenario").value = saved?.poster.scenario ?? (key === "groundstroke" ? key : "serve");
    $("scenario-hint").textContent = scenarios[$("scenario").value];
    palette = saved?.poster.palette ?? palette;
    all("[data-palette]").forEach(el => pressed(el, el.dataset.palette === palette));
    $("photo-label").textContent = file ? file.name : "实拍样片 · " + ref.label;
    $("source-image").src = url;
    $("proof-photo").style.setProperty("--photo-ratio",image.naturalWidth / image.naturalHeight);
    $("proof-photo").style.aspectRatio = image.naturalWidth + " / " + image.naturalHeight;
    analysis = saved?.analysis ?? initialAnalysis();
    subject = saved?.review.subject ?? null;
    if (analysis.status === "running") {
      analysis = {...initialAnalysis(), status:"error", message:"上次姿态分析未完成，可重新分析原片。"};
    }
    marks = saved?.review.marks ?? [];
    nextId = marks.reduce((next, mark) => Math.max(next, mark.id + 1), saved?.review.nextId ?? 1);
    selected = view?.selected ?? null; moving = false; keyboardPoint = {x:.5,y:.5};
    chooseKind(view?.kind ?? kind);
    mode = view?.mode ?? mode;
    $("joint-detail").hidden = true; $("cursor").hidden = true;
    $("show-joints").checked = view?.showJoints ?? true;
    for (const fmt of Object.keys(framings)) {
      const prior = saved?.review.byFormat?.[fmt];
      editions[fmt] = restoredEdition(prior,reviewData(fmt),prior && assessment(fmt,prior).ready,
        format===fmt ? saved?.review : null);
    }
    renderCredit(); renderEvidence(); renderMarks(); drawModes(); notice();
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
  $("analysis-state").textContent = stateLabels[status];
  $("analysis-banner").dataset.status = status;
  $("subject-field").hidden = !(people?.length>1);
  $("subject").replaceChildren(new Option("选择主体，编号见原图",""),
    ...(people ?? []).map((person,i)=>new Option("人物 "+(i+1)+" · "+person.joints.length+" 个点",String(i))));
  $("subject").value = subject===null ? "" : String(subject);
  $("analyze").querySelector("span").textContent = status === "running" ? "取消分析" : status === "done" ? "重新分析" : "分析原片";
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
    if (total) box.append("青色圆点为模型定位，橙点为低分定位。点原片圆点查看分数。黄色数字为人工标记。");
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
function cancelAnalysis() {
  if (!controller || analysis.status!=="running" || loading) return;
  controller.abort();
  controller = null;
  analysis = {...initialAnalysis(),status:"error",message:"已取消本次分析。保留人工标记与意见，可退修或重新分析。"};
  invalidate("本次分析已取消"); renderEvidence(); renderMarks();
  void saveCurrent("取消姿态分析");
}
async function analyze() {
  if (offline || !source || loading || analysis.status === "running") return;
  const candidate = source, aborter = new AbortController();
  controller = aborter;
  // The operator can cancel and retry while still on the very same photo.
  const active = () => source===candidate && controller===aborter && !aborter.signal.aborted;
  setMode("review"); subject = null; notice();
  $("joint-detail").hidden = true;
  analysis = { ...initialAnalysis(), status: "running", message: "正在将完整原片编码为正向 PNG…" };
  invalidate("重新分析原片");
  renderEvidence(); renderMarks(); void saveCurrent("开始姿态分析");
  const progress = message => { if (active()) { analysis.message = message; renderEvidence(); } };
  try {
    const { blob, width, height } = await inferenceImage(candidate.image);
    if (!active()) return;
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
      if (!active()) return;
      progress((loopback ? "Mac 服务暂不可用，已切换浏览器。" : "") + "正在加载浏览器本地模型并分析照片，首次加载可能需要片刻…");
      engine = "MediaPipe Pose Landmarker Lite";
      result = await detectTennisPose(blob,aborter.signal);
    }
    const people = validatePeople(result);
    if (!active()) return;
    analysis = { status:"done", engine, people, input:{width,height,type:blob.type}, message:"" };
  } catch (error) {
    if (!active()) return;
    analysis = { ...initialAnalysis(), status:"error", message:(error.message || "姿态分析暂不可用。") + " 可继续人工标记或重试。" };
  } finally {
    if (active()) {
      controller = null;
      invalidate("原片分析已更新"); renderEvidence(); renderMarks(); void saveCurrent("姿态分析结果");
    }
  }
}

function chooseKind(value) {
  kind = value;
  $("start-box").textContent = sketch ? "取消框选" : "框选" + kindLabels[kind];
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
function renderMarks({review=true}={}) {
  const layer = $("points");
  layer.replaceChildren();
  updateCoverage();
  if (review) renderReview();
  const p = source && placement();
  const status = point => inPoster(point, p) ? "入画" : "在成片画外";
  $("joint-switch").hidden = !analysis.people?.some(person => person.joints.length);
  layer.classList.toggle("hide-joints", !$("show-joints").checked);
  analysis.people?.forEach((person, index) => {
    const other = subject!==null && index!==subject ? " other" : "";
    if (person.joints.length && analysis.people.length>1 && $("show-joints").checked) {
      const tag = document.createElement("span");
      tag.className = "person-tag"+other;
      const anchor = person.joints.find(j=>j.name==="nose") ?? person.joints[0];
      tag.style.left = clamp(anchor.x,.08,.92)*100+"%";
      tag.style.top = clamp(anchor.y,.14,1)*100+"%";
      tag.textContent = "人物 "+(index+1);
      layer.append(tag);
    }
    person.joints.forEach(joint => {
    const label = "人物 " + (index+1) + " · " + (names[joint.name] ?? joint.name) + " · " + confidenceLabel() + " " + Math.round(joint.confidence*100) + "% · " + status(joint);
    layer.append(pointButton(joint, "joint" + other + (joint.confidence < lowThreshold ? " low" : "") + (inPoster(joint,p) ? "" : " outside"), label, () => {
      $("joint-detail").textContent = label + " · 原片坐标 (" + joint.x.toFixed(3) + ", " + joint.y.toFixed(3) + ")";
      $("joint-detail").hidden = false;
      $("marker-help").textContent = $("joint-detail").textContent;
    }));
    });
  });
  marks.forEach(mark => {
    const label = "标记 " + mark.id + " · " + kindLabels[mark.kind] + " · " + (mark.bounds ? "中心" : "单点") + status(mark);
    const button = pointButton(mark, "manual" + (inPoster(mark,p) ? "" : " outside") + (mark.id === selected ? " selected" : ""), label, () => {
      sketch = null;
      selected = mark.id; moving = false; chooseKind(mark.kind); renderMarks(); saveView(); $("marker-note").focus();
    });
    button.textContent = mark.id; layer.append(button);
  });
  const current = marks.find(mark => mark.id === selected);
  $("marker-editor").hidden = !current;
  $("marker-help").textContent = moving ? "点选原片上的新位置。" : "点选原片落点。选择数字可修改、移动或移除标记。";
  if (current) {
    $("move-marker").hidden = Boolean(current.bounds);
    $("bound-marker").textContent = current.bounds ? "重画范围" : "补画范围";
    $("marker-name").textContent = "标记 " + current.id + " · " + kindLabels[current.kind] + " · " + (current.bounds ? "中心" : "单点") + status(current) + " (" + current.x.toFixed(3) + ", " + current.y.toFixed(3) + ")";
    $("marker-note").value = current.note;
  }
}
function placeMark(x, y) {
  if (!source || loading || mode !== "review") return;
  if (sketch) {
    if (!sketch.start) {
      sketch.start = {x,y}; keyboardPoint = {x,y}; renderRegions(placement()); return;
    }
    const bounds = rectangle(sketch.start,{x,y});
    if ((bounds.right-bounds.left)*source.image.naturalWidth<1 || (bounds.bottom-bounds.top)*source.image.naturalHeight<1) {
      $("draw-help").textContent = "范围太小，请再点另一个对角。"; return;
    }
    const center = {x:(bounds.left+bounds.right)/2,y:(bounds.top+bounds.bottom)/2,bounds};
    const existing = marks.find(mark => mark.id === sketch.id);
    if (existing) Object.assign(existing,center);
    else { selected = nextId++; marks.push({id:selected,kind,note:"",...center}); }
    sketch = null; $("show-regions").checked = true;
  } else if (moving) {
    const marker = marks.find(mark => mark.id === selected);
    if (marker) Object.assign(marker, { x, y });
  } else {
    selected = nextId++;
    marks.push({ id:selected, kind, x, y, note:"" });
  }
  moving = false; invalidate("原片标记已改"); renderMarks(); void saveCurrent("更新原片标记");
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
async function readCandidate(key) {
  const saved = candidateDrafts.get(key);
  if (key==="upload" && saved?.photo.file?.id) return fromSnapshot(saved);
  return {key,file:key==="upload" ? lastFile : null,saved:saved && structuredClone(saved)};
}
const switchCandidate = key => loadCandidate(()=>readCandidate(key),"切换候选照片");
$("candidate").addEventListener("change", event => void switchCandidate(event.target.value));

// Read both crops without selecting a draft, assigning a new edition or saving.
async function selectionInput(key) {
  const active = key===source.key, ref = references[key];
  const {file,saved} = active ? {file:source.file,saved:snapshot(false)} : await readCandidate(key);
  const digest = active ? source.digest : await originalDigest(key,file);
  const image = active ? source.image : new Image();
  if (!active) {
    const url = file ? URL.createObjectURL(file) : ref.url;
    try { image.src=url; await image.decode(); }
    finally { if (file) URL.revokeObjectURL(url); }
  }
  const review = saved?.review, poster = saved?.poster;
  const frames = {};
  for (const format of Object.keys(formatNames)) {
    const existing = poster?.format===format ? poster.framing : poster?.framings?.[format];
    const edition = review?.byFormat?.[format];
    frames[format] = {...(existing ?? initialCrop(image,ref,format)), initial:!existing,
      id:edition?.id,decision:edition?.decision ?? "pending"};
  }
  return {key,name:ref?.label ?? file.name,digest,image,width:image.naturalWidth,height:image.naturalHeight,
    origin:ref ? "随附样片" : "导入照片",title:poster?.title ?? ref?.title ?? "",
    credit:ref ? ref.artist+" · "+ref.license : saved?.credit ?? "",
    scope:review?.scope ?? (ref?"仅本机审片演示":""),guides:guideRegions(key),marks:review?.marks ?? [],
    limitation:missingOriginal(key,digest) ? "原片缺脚，须换图" : review?.incomplete ? "人工标注原片不全，须换图" : "",
    analysis:saved?.analysis ?? initialAnalysis(),subject:review?.subject,frames};
}
selectionDialog($, download, () => Promise.all([...$("candidate").options].map(async ({value:key})=>{
  try { return await selectionInput(key); }
  catch { return {key,name:references[key]?.label ?? "导入照片",error:"原片读取失败，请回工作台重试"}; }
})), async (key,format)=>{
  if (key!==source.key && !await switchCandidate(key)) return;
  if (source.key!==key || loading) return;
  document.querySelector('button[data-format="'+format+'"]').click();
  $("edit-tab").click();
  $("poster").focus({preventScroll:true});
});
for (const next of ["edit","review"]) $(next + "-tab").onclick = () => {
  if (mode !== next) { setMode(next); saveView(); }
};
$("swap-focus").onclick = () => {
  $(mode==="edit" ? "review-tab" : "edit-tab").click();
  $(mode==="edit" ? "poster" : "proof-photo").focus({preventScroll:true});
};
$("adjust-frame").onclick = () => {
  frameOpen = mode === "review" || !frameOpen;
  setMode("edit"); saveView();
  if (frameOpen) document.querySelector(".inspector").scrollTop=0;
};
all("button[data-format]").forEach(button => button.onclick = () => {
  if (!source || loading || source.format === button.dataset.format) return;
  endDrag();
  selectFormat(button.dataset.format);
  notice();
  $("joint-detail").hidden = true;
  drawModes(); renderMarks();
  if (!source.previewRevision) void saveCurrent(source.format === "portrait" ? "切换竖版成片" : "切换横版成片");
});
$("show-crop").onchange = () => {
  $("guide-key").classList.toggle("off",!$("show-crop").checked); updateCoverage(); saveView();
};
$("show-regions").onchange = () => { updateCoverage(); saveView(); };
$("protect-frame").onclick = () => {
  const prior = activeFrame();
  applyFrame(protectFrame(source.metrics,prior,protectionPoints()));
  if (prior === activeFrame()) notice("标记和主体非低分关节已有留白，请目视核对未标注部位。");
  else notice("已调整当前版式。请复核拍框和手脚，原片缺失的部分无法恢复。");
};
$("undo-frame").onclick = () => { if (undoFrame) applyFrame(undoFrame,{undo:true}); };
$("fit-photo").onclick = () => applyFrame(fitPhoto(source.metrics));
$("fill-photo").onclick = () => applyFrame(zoomPhoto(source.metrics, activeFrame(), 1));
$("reset-frame").onclick = () => applyFrame(source.initialFrame);
function zoomTo(value, continuous) {
  const min = source.metrics.minZoom;
  const zoom = min * (3 / min) ** (clamp(value,0,100) / 100);
  applyFrame(zoomPhoto(source.metrics, activeFrame(), zoom),{continuous});
}
$("frame-zoom").oninput = event => zoomTo(event.target.valueAsNumber,true);
$("zoom-in").onclick = () => zoomTo($("frame-zoom").valueAsNumber+3,false);
$("zoom-out").onclick = () => zoomTo($("frame-zoom").valueAsNumber-3,false);
for (const axis of ["x","y"]) $("frame-" + axis).oninput = event => {
  applyFrame({...activeFrame(), [axis]:(event.target.valueAsNumber + 100)/200},{continuous:true});
};
for (const input of all('input[type="range"]')) {
  input.onpointerdown = event => {
    if (event.isPrimary && event.button===0) { finishFrameGesture(); rangeOwner=input; }
  };
  input.onchange = input.onblur = input.onpointerup = input.onpointercancel = input.onlostpointercapture = () => {
    if (rangeOwner===input) rangeOwner = null;
    finishFrameGesture();
  };
}
window.addEventListener("pagehide",endDrag);
window.addEventListener("blur",endDrag);
document.addEventListener("visibilitychange",()=>{ if (document.hidden) endDrag(); });
$("poster").onkeydown = event => {
  if (mode!=="edit" || !source || loading || drag || event.altKey || event.ctrlKey || event.metaKey) return;
  const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
  if (delta) {
    event.preventDefault();
    const p=placement(), step=event.shiftKey ? 20 : 2;
    applyFrame(positionPhoto(source.metrics,activeFrame().zoom,p.left+delta[0]*step,p.top+delta[1]*step),{continuous:true});
  } else if (["-","=","+"].includes(event.key)) {
    event.preventDefault();
    zoomTo($("frame-zoom").valueAsNumber+(event.key==="-"?-1:1),true);
  }
};
$("poster").onkeyup = event => { if (!drag && /^(Arrow|[-=+])/.test(event.key)) finishFrameGesture(); };
$("poster").onpointerdown = event => {
  if (mode!=="edit" || !source || loading || drag || event.button !== 0) return;
  const canvas = $("poster"), rect = canvas.getBoundingClientRect(), p = placement();
  const posterX = (event.clientX - rect.left) * canvas.width / rect.width;
  const posterY = (event.clientY - rect.top) * canvas.height / rect.height;
  const origin = {x:(posterX-p.left)/p.width, y:(posterY-p.top)/p.height};
  if (origin.x !== clamp(origin.x) || origin.y !== clamp(origin.y) || !inPoster(origin,p)) return;
  finishFrameGesture();
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add("dragging");
  drag = { id:event.pointerId, startX:event.clientX, startY:event.clientY, placement:p, zoom:activeFrame().zoom };
};
$("poster").onpointermove = event => {
  if (!drag || event.pointerId !== drag.id) return;
  const rect = $("poster").getBoundingClientRect();
  const left = drag.placement.left + (event.clientX-drag.startX) * $("poster").width / rect.width;
  const top = drag.placement.top + (event.clientY-drag.startY) * $("poster").height / rect.height;
  applyFrame(positionPhoto(source.metrics, drag.zoom, left, top),{continuous:true});
};
for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
  $("poster").addEventListener(type, event => { if (event.pointerId === drag?.id) endDrag(); });
}
$("analyze").onclick = () => analysis.status==="running" ? cancelAnalysis() : analyze();
$("show-joints").onchange = () => { renderMarks(); saveView(); };
$("edit-credit").onclick = () => $("upload-credit").focus();
$("upload-credit").oninput = event => {
  if (!source?.file) return;
  source.creditLine = event.target.value.trim();
  fileCredits.set(source.file, event.target.value);
  changeDesign("署名已改");
};
$("event-title").oninput = () => changeDesign("标题已改");
$("event-date").oninput = () => changeDesign("日期已改");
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
    invalidate("标记类型已改"); renderMarks();
    void saveCurrent("更改标记类型");
  } else saveView();
});
$("proof-photo").onclick = event => {
  const bounds = $("proof-photo").getBoundingClientRect();
  placeMark(Math.max(0, Math.min(1, (event.clientX-bounds.left)/bounds.width)),
    Math.max(0, Math.min(1, (event.clientY-bounds.top)/bounds.height)));
};
$("proof-photo").onpointermove = event => {
  if (!sketch?.start) return;
  const rect = $("proof-photo").getBoundingClientRect();
  renderSketch({x:clamp((event.clientX-rect.left)/rect.width),y:clamp((event.clientY-rect.top)/rect.height)});
};
function drawBox(id) {
  moving = false;
  sketch = sketch && sketch.id === id ? null : {id};
  renderMarks();
  if (sketch) $("proof-photo").focus();
}
$("start-box").onclick = () => drawBox(sketch?.id ?? null);
$("bound-marker").onclick = () => drawBox(selected);
document.addEventListener("keydown",event => {
  if (event.key === "Escape" && (sketch || moving) && !document.querySelector("dialog[open]")) {
    sketch = null; moving = false; renderMarks();
  }
});
$("proof-photo").onkeydown = event => {
  if (event.target !== $("proof-photo")) return;
  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); placeMark(keyboardPoint.x, keyboardPoint.y); return; }
  const step = event.shiftKey ? .05 : .01;
  const delta = {ArrowLeft:[-step,0], ArrowRight:[step,0], ArrowUp:[0,-step], ArrowDown:[0,step]}[event.key];
  if (!delta) return;
  event.preventDefault();
  keyboardPoint.x = Math.min(1, Math.max(0, keyboardPoint.x + delta[0]));
  keyboardPoint.y = Math.min(1, Math.max(0, keyboardPoint.y + delta[1]));
  renderSketch(keyboardPoint);
  $("cursor").hidden = false; $("cursor").style.left = keyboardPoint.x*100 + "%"; $("cursor").style.top = keyboardPoint.y*100 + "%";
};
$("proof-photo").onblur = () => { $("cursor").hidden = true; };
$("marker-note").oninput = () => {
  const marker = marks.find(mark => mark.id === selected);
  if (!marker) return;
  marker.note = $("marker-note").value;
  invalidate("标记说明已改"); void saveCurrent("修改标记说明");
};
$("move-marker").onclick = () => { sketch = null; moving = true; renderMarks(); $("proof-photo").focus(); };
$("delete-marker").onclick = () => {
  sketch = null;
  marks = marks.filter(mark => mark.id !== selected); selected = null; moving = false; invalidate("标记已移除"); renderMarks(); void saveCurrent("移除原片标记");
};
$("finish-marker").onclick = () => { sketch = null; selected = null; moving = false; renderMarks(); saveView(); };
$("subject").onchange = () => {
  subject = $("subject").value === "" ? null : Number($("subject").value);
  invalidate("动作主体已改"); renderMarks(); void saveCurrent("选择动作主体");
};
$("source-incomplete").onchange = () => {
  invalidate("原片完整性已改"); renderMarks(); void saveCurrent("核对原片完整性");
};
$("usage-scope").oninput = () => { invalidate("许可范围已改"); void saveCurrent("更新许可范围"); };
$("jump-checks").onclick = $("open-checks").onclick = () => {
  if (mode!=="review") { setMode("review"); saveView(); }
  $("checks").focus(); $("checks").scrollIntoView({block:"nearest"});
};
$("check-preview").onclick = () => $("view-poster").click();
for (const key of ["action","rights"]) $("check-"+key).onchange = event => {
  changeReview({[key]:event.target.checked}); void saveCurrent("更新本版人工复核");
};
$("review-comment").oninput = () => { changeReview({comment:$("review-comment").value}); void saveCurrent("修改审片意见"); };
$("pose-correction").oninput = () => {
  changeReview({correction:$("pose-correction").value,action:false});
  void saveCurrent("复核画外关节定位");
};
for (const value of ["pass","reject"]) $(value).onclick = () => {
  if (!source || loading || sketch || moving || analysis.status==="running") return;
  const check = assessment();
  if (value==="pass" && !check.ready) return;
  if (value==="reject" && !visibleText(edition().comment) && !check.blockers.length) {
    $("review-comment").focus(); $("check-status").textContent = "请写明退修原因，方便设计师修改。"; return;
  }
  changeReview({decision:value,decidedAt:new Date().toISOString(),...(value==="reject" ? {action:false,rights:false} : {})});
  edition().binding = binding(reviewData(source.format),edition());
  void saveCurrent(decisions[value]+" · "+formatNames[source.format]);
};

$("view-poster").onclick = () => {
  if (!source || loading) return;
  endDrag();
  const preview = $("poster"), full = $("large-poster");
  full.width = preview.width; full.height = preview.height;
  full.getContext("2d",{willReadFrequently:true}).drawImage(preview, 0, 0);
  full.setAttribute("aria-label", "完整成片 · " + ($("event-title").value.trim() || $("photo-label").textContent));
  $("large-dimension").textContent = full.width + " × " + full.height + " PX";
  $("poster-dialog").showModal();
};
function archivePrefix() {
  return source.previewRevision ? "历史版本-"+source.previewRevision+"-" : "";
}
function downloadStem() {
  return archivePrefix()+[fileStem().slice(0,80),formatNames[source.format],deliveryStates[edition().decision],edition().id].join("-");
}
$("export-poster").onclick = async () => {
  try {
    const name = downloadStem();
    download(await pngBlob($("poster")), name + "-poster.png"); notice("海报 PNG 已生成。");
  } catch (error) { notice(error.message); }
};
function reviewRecord(format=source.format) {
  const { ref, image, file } = source;
  const e = editions[format], check = assessment(format);
  const metrics = frameMetrics(image,format), crop = photoPlacement(metrics,source.framings[format]);
  const {decision,decidedAt,comment,id,action,rights,reason} = e;
  return {
    schema:"mt02-tennis-review/v1",
    editionId:id, ruleVersion,
    image:{
      name:file?.name ?? ref.work, width:image.naturalWidth, height:image.naturalHeight, sha256:source.digest,
      origin:file ? "user-upload" : "licensed-reference",
      ...(file ? {bytes:file.size, lastModified:source.lastModified, credit:{statement:source.creditLine}} : {
        credit:{work:ref.work, artist:ref.artist, license:ref.license, licenseUrl:ref.licenseUrl, source:ref.source},
      }),
    },
    coordinates:"Original upright image; normalized x,y; origin at top left",
    poster:{ ...designFor(format), visibleSourcePolygon:sourceOutline(crop), composition:metrics.layout.composition },
    crop:{regions:check.regions, insetPx:safeInset, sourceLimitation:limitation()},
    usageScope:$("usage-scope").value.trim(),
    pose:{ ...analysis, assessment:check.pose, hints:analysis.people ? evidenceHints(analysis.people, $("scenario").value, confidenceLabel()) : [] },
    review:{ decision, confirmed:decision === "pass", decidedAt, markers:marks.map(mark => ({...mark, inPoster:inPoster(mark,crop)})),
      comment, correction:e.correction ?? "", checks:{action,rights}, reason, blockers:check.blockers, warnings:check.warnings, unchecked:check.checks },
  };
}
// Capture immutable metadata and raster within one turn, including for the
// inactive layout. No layout switch, view-save or change to the live canvas.
async function capture(format=source.format) {
  const record = structuredClone(reviewRecord(format));
  const canvas = format===source.format ? $("poster") : document.createElement("canvas");
  if (canvas!==$("poster")) paintPoster(canvas,{...source,metrics:frameMetrics(source.image,format)},record.poster,editions[format]);
  const png = await pngBlob(canvas);
  return {png,record:await pairRecord(record,png)};
}
setupChannel({$,download,snapshot() {
  endDrag();
  const current=source, stamp=edition(), pending=capture();
  return {pending,trace:(canvas,design,callback)=>paintPoster(canvas,current,design,stamp,callback)};
}});
$("export-review").onclick = async () => {
  try {
    const name = downloadStem();
    const {record} = await capture();
    download(new Blob([JSON.stringify(record,null,2)],{ type:"application/json" }),name + "-review.json");
    notice("审片记录 JSON 已生成 · " + record.editionId);
  } catch(error) { notice(error.message); }
};
function deliverySheet(record) {
  const {image, poster, review} = record;
  const credit = image.credit;
  const lines = [
    poster.title || "无标题海报",
    deliveryStates[review.decision] + " · " + poster.width + " × " + poster.height + " px",
    "本版编号　" + record.editionId,
    "PNG SHA-256　" + (record.pngSha256 || "本机不支持"),
    "本次用途　" + (record.usageScope || "未填写"),
    "原片分析　" + stateLabels[record.pose.status] + " · " + (record.pose.engine || "无模型结果"),
    "动作主体　" + (record.pose.assessment.selected===null ? "尚未选定" : "人物 "+(record.pose.assessment.selected+1)),
    "",
    "活动日期　" + (poster.date || "未填写"),
    "来源影像　" + image.name,
    "原片 SHA-256　" + (image.sha256 || "本机不支持"),
    "摄影与许可　" + (credit.statement || [credit.artist, credit.license].filter(Boolean).join(" · ") || "未填写"),
    ...[credit.source, credit.licenseUrl].filter(Boolean),
    "",
    "人工审片　" + decisions[review.decision],
    "审片时间　" + (review.decidedAt || "尚无决定"),
    "审片意见　" + (review.comment || "未填写"),
    ...(review.correction ? ["主体定位人工复核　"+review.correction] : []),
    "人工核对　动作 " + (review.checks.action ? "已核" : "待核") + " · 标题、署名与用途 " + (review.checks.rights ? "已核" : "待核"),
    ...review.blockers.map(v=>"待处理　"+v),
    ...review.warnings.map(v=>"注意　"+v),
    review.reason,
    "原片标记　" + review.markers.length + " 处",
    ...record.crop.regions.map(regionLabel),
    "范围为人工标注，单点不证明动作完整。许可需按用途另行核验。",
  ];
  for (const mark of review.markers) {
    lines.push("#" + mark.id + " " + kindLabels[mark.kind] + " · " + (mark.bounds ? "中心" : "单点") + (mark.inPoster ? "在成片内" : "在成片外") + " · " + (mark.note || "无备注"));
  }
  return lines.join("\n") + "\n";
}
async function exportPackage(both) {
  if (loading || !source || packaging || sketch || moving) return;
  const formats = both ? Object.keys(formatNames) : [source.format];
  if (both && formats.some(f=>editions[f]?.decision!=="pass" || !assessment(f).ready)) return;
  packaging = true;
  updateExports();
  $("delivery-message").textContent = "正在整理交付包…";
  try {
    const {title,width,height} = design();
    const prefix = archivePrefix(), revision = source.previewRevision;
    const name = (title || fileStem()).replace(/[\\/:*?"<>|]/g, "_");
    const items = await Promise.all(formats.map(f=>capture(f)));
    const files = {};
    for (const {png,record} of items) {
      const folder = both || prefix ? prefix+formatNames[record.poster.format]+"-"+record.editionId+"/" : "";
      const note = revision ? "历史版本 #"+revision+"，仅供追溯。请返回工作台核对当前稿。\n" : "";
      files[folder+deliveryStates[record.review.decision]+".png"]=new Uint8Array(await png.arrayBuffer());
      files[folder+"审片交付单.txt"]=strToU8(note+deliverySheet(record));
      files[folder+"审片记录.json"]=strToU8(JSON.stringify(record,null,2));
    }
    const ids = items.map(item=>item.record.editionId).join("-");
    const label = both ? "双版审定稿" : deliveryStates[items[0].record.review.decision];
    const suffix = both ? "" : "-"+width+"x"+height;
    const archive = zipSync(files,{level:0});
    download(new Blob([archive], {type:"application/zip"}), prefix+name.slice(0,80)+"-"+ids+suffix+"-"+label+".zip");
    $("delivery-message").textContent = "已生成" + prefix + label + "交付包 · " + ids;
  } catch (error) {
    $("delivery-message").textContent = "生成交付包失败，可重试。" + error.message;
  } finally {
    packaging = false;
    updateExports();
  }
}
$("export-package").onclick = () => exportPackage(false);
$("export-both").onclick = () => exportPackage(true);
let verifyRun = 0;
function showPairStatus() {
  if (!verifiedPair || !source) return;
  const {info,format,editionId,decision} = verifiedPair;
  const current = editions[format];
  const same = current?.id===editionId && current.decision===decision;
  const result = $("verify-result");
  result.dataset.error = String(!same || Boolean(source.previewRevision));
  result.textContent = "文件匹配 · "+info+"。" + (source.previewRevision ?
    "当前打开历史版本，请返回当前稿核对版号。" : same ? "与当前照片的"+formatNames[format]+"编号一致。" :
    "与当前照片的"+formatNames[format]+"版号不一致，请勿混用。");
}
async function checkDownloads() {
  const run = ++verifyRun;
  verifiedPair = null;
  const result = $("verify-result");
  const [png] = $("verify-png").files, [json] = $("verify-json").files;
  const [original] = $("verify-original").files;
  $("clear-original").hidden = !original;
  result.dataset.error = "false";
  if (!png || !json) { result.textContent = "请再选择对应的 "+(png ? "JSON" : json ? "PNG" : "PNG 和 JSON")+" 文件。"; return; }
  result.textContent = "本机核对中…";
  try {
    const pair = await verifyPair(png,json,original);
    if (run===verifyRun) { verifiedPair=pair; showPairStatus(); }
  } catch (error) {
    if (run===verifyRun) { result.dataset.error = "true"; result.textContent = error.message; }
  }
}
for (const id of ["verify-png","verify-json","verify-original"]) $(id).onchange = checkDownloads;
$("clear-original").onclick = () => {
  $("verify-original").value = "";
  void checkDownloads();
};
$("save-current").onclick = () => void saveCurrent("保存当前制片", true);
$("return-live").onclick = async () => {
  if (!liveDraft || loading) return;
  const prior = liveDraft;
  if (await loadCandidate(()=>prior)) liveDraft=null;
};

const historyPanel = $("history-panel");
const versionSelect = $("history-list");
const versions = historyList({
  host: historyPanel, select: versionSelect, open: $("open-revision"), message: $("history-status"),
  read: options => store.history(options),
});
$("history-toggle").onclick = () => {
  endDrag();
  historyPanel.hidden = !historyPanel.hidden;
  $("history-toggle").setAttribute("aria-expanded", String(!historyPanel.hidden));
  if (historyPanel.hidden) versions.pause();
  else return versions.show();
};
$("open-revision").onclick = async () => {
  const revision = Number(versionSelect.value);
  if (!revision) return;
  const prior = liveDraft ?? (source ? {key:source.key,file:source.file,saved:snapshot()} : null);
  const opened = await loadCandidate(async () => ({...await fromSnapshot(await store.readRevision(revision)),previewRevision:revision}));
  if (opened) {
    liveDraft = prior;
    showPairStatus();
    workspaceNote("正在预览历史版本 #"+revision+"，继续编辑会保存为新版本。", "设为当前版本");
    $("history-panel").hidden = true;
    $("history-toggle").setAttribute("aria-expanded", "false");
  }
};

async function readWorkspace() {
  let saved;
  try {
    saved = store ? await store.load() : null;
    connected = Boolean(store);
  } finally {
    initializing = false;
    renderBusy();
  }
  return saved === null ? {key:example} : fromSnapshot(saved);
}
$("retry-source").onclick = async () => {
  if (source || loading) return;
  initializing = true;
  await loadCandidate(readWorkspace);
  if (!loading) $(source ? "candidate" : "retry-source").focus({preventScroll:true});
};
void loadCandidate(readWorkspace);

;window.ylHandoff("19 · 底线制片室 · 网球海报审片", (add) => {
  if(!source||loading) {
    add('扩展 · 审片','等待原片','尚未载入可用照片。','选择获准使用的原片或样片。',1)
    return
  }
  const crop=placement()
  const {decision,id,comment,reason}=edition()
  const audit=assessment()
  if(source.previewRevision) add("扩展 · 历史版本","历史版本 #"+source.previewRevision,"此处为当时的审片记录。","请返回当前稿核对决定。",1)
  add("扩展 · 本版审片",formatNames[source.format]+" · "+decisions[decision]+" · "+id,
    [stateLabels[analysis.status],analysis.engine,comment,reason,edition().correction && "定位复核 "+edition().correction,...audit.blockers,...audit.warnings].filter(Boolean).join(" · "),
    audit.checks.length ? "待核对"+audit.checks.join("、") : "本版复核记录随交付包保存，请按编号核对。",decision==="pass"?3:1)
  const {cut,near}=inspectMarks(source.guides,marks,crop)
  for(const region of [...cut,...near]) add('扩展 · 范围',regionLabel(region),
    '原片左上、右下（%） '+Object.values(region.bounds).map(v=>(v*100).toFixed(1)).join(' / '),
    '点「保留动作范围」后沿四边复核。',region.status==='inside'?2:1)
  if(limitation()) add('扩展 · 原片','原图缺失',limitation(),'更换原图。',1)
  const joints=subjectJoints()
  const points=joints.filter(j=>!inPoster(j,crop))
  const cuts=marks.filter(m=>!inPoster(m,crop))
  const credit=!source.file||visibleText(source.creditLine)
  const risk=audit.blockers.length>0
  add('扩展 · 取景',formatNames[source.format]+" · "+decisions[decision],
    `人工点或中心画外 ${cuts.length}/${marks.length}，范围出画 ${cut.length}/${audit.regions.length}，`+(joints.length?`主体人物 ${audit.pose.selected+1} · 关节画外 ${points.length}/${joints.length}，低分 ${joints.filter(j=>j.confidence<lowThreshold).length}`:
      analysis.people?.length>1 ? "多人 · 待选主体" : "尚无可用主体关节数据"),
    decision==="pass" ? "已逐版人工核对，保留原始定位和复核依据。" :
      cuts.length||points.length||cut.length?'回看画外范围、标记和关节，核对拍框与四肢后重新审片。':'逐边核查整个拍框，点在画内不能证明物体完整。',risk||decision==='reject'?1:decision==="pass"?3:2)
  for(const m of cuts) add('扩展 · 画外标记','标记 #'+m.id,`原片横向 ${Math.round(m.x*100)}%，纵向 ${Math.round(m.y*100)}%`,'在原片审片中定位该点，调整取景。',1)
  add('扩展 · 署名',source.file?'导入照片':'内置参考片',
    (credit ? (source.creditLine || source.ref.artist+" · "+source.ref.license) : '尚未填写摄影与许可。')+" · 用途："+($("usage-scope").value.trim()||"未填写"),
    decision==='pass'&&!risk?'复核授权并留存本版审片记录。':'待人工复核后再决定发布。',credit && visibleText($("usage-scope").value) && !printField("credit",source.creditLine).issue ? 3 : 1)
})
