import { inPoster } from "./tennis-framing.js";
import { expected, names, lowThreshold, edgeThreshold } from "./tennis-evidence.js";
import { inspectMarks, regionLabel } from "./tennis-regions.js";
import { printField, visibleText } from "./tennis-copy.js";

export const formatNames = {landscape:"横版", portrait:"竖版"};
export const stateLabels = {idle:"未分析",running:"分析中",error:"分析未完成",done:"已分析"};
export const decisions = {pending:"待人工审片",pass:"人工已确认",reject:"已退回修改"};
export const ruleVersion = "MT02-full-action-2";

export function poseReport(analysis, scenario, subject, placement) {
  const people = analysis.people ?? [];
  const selected = people.length === 1 ? 0 : Number.isInteger(subject) && people[subject] ? subject : null;
  const persons = people.map(({joints}, index) => {
    const low = joints.filter(j => j.confidence < lowThreshold);
    const outside = joints.filter(j => !inPoster(j,placement));
    const near = joints.filter(j => Math.min(j.x,j.y,1-j.x,1-j.y) < edgeThreshold);
    const missing = expected[scenario].filter(name => !joints.some(j => j.name === name));
    return {number:index+1, count:joints.length, low:low.map(j=>j.name), outside:outside.map(j=>j.name),
      near:near.map(j=>j.name), missing};
  });
  return {selected, persons, lowThreshold, edgeThreshold,
    score:analysis.engine === "MediaPipe Pose Landmarker Lite" ? "visibility" : "confidence"};
}

const jointList = keys => keys.map(k=>names[k] ?? k).join("、");
export function assess({analysis, scenario, subject, placement, guides, marks, limitation, title = "", credit, scope, edition}) {
  const pose = poseReport(analysis,scenario,subject,placement);
  const person = pose.persons[pose.selected];
  const {regions,cut,near,outside} = inspectMarks(guides,marks,placement);
  const blockers = [], warnings = [];
  if (limitation) blockers.push(limitation);
  if (cut.length) blockers.push(...cut.map(regionLabel));
  const out = outside.filter(m=>!m.bounds);
  if (out.length) blockers.push("标记点 "+out.map(m=>"#"+m.id).join("、")+" 在画外，请复核取景。");
  if (!regions.some(r=>r.kind==="racket")) blockers.push("请在原片框选完整拍框，单点不能证明完整。");
  if (analysis.status!=="done") blockers.push({
    idle:"原片未分析，请先分析原片。",running:"正在分析原片。",error:"分析未完成，请重试。可先标记或退修。",
  }[analysis.status]);
  else if (!pose.persons.length) blockers.push("模型未返回人物，请人工记录并重试或换图。");
  else if (!person) blockers.push("有多个人物，请选择动作主体。");
  else if (!person.count) blockers.push("主体没有关节数据，请重试或重选主体。");
  if (person) {
    if (person.outside.length) warnings.push("主体画外关节："+jointList(person.outside));
    if (person.low.length) warnings.push("主体低分："+jointList(person.low));
    if (person.missing.length) warnings.push("主体缺少定位："+jointList(person.missing));
    if (person.near.length) warnings.push("主体靠近原片边缘："+jointList(person.near));
    if (person.outside.length && !visibleText(edition.correction ?? ""))
      blockers.push("主体关节在画外。请调整取景，仅在模型定位有误时填写本版人工复核依据。");
  }
  if (near.length) warnings.push(...near.map(regionLabel));
  const titleIssue = printField("title",title).issue;
  const creditIssue = printField("credit",credit).issue;
  if (titleIssue) blockers.push(titleIssue);
  else if (!title.trim()) warnings.push("本版不印赛事标题，请核对是否留空。");
  if (creditIssue) blockers.push(creditIssue);
  else if (!credit.trim()) blockers.push("缺少摄影署名与许可说明。");
  if (!visibleText(scope)) blockers.push("请填写本次用途和许可范围。");
  const checks = [];
  if (!edition.action) checks.push("拍框、手脚及动作");
  if (!edition.rights) checks.push("标题、署名及用途");
  return {pose,regions,blockers,warnings,checks,ready:!blockers.length && !checks.length};
}

export function freshEdition(comment = "", reason = "") {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), v=>v.toString(16).padStart(2,"0")).join("");
  return {id, decision:"pending", decidedAt:null, comment, correction:"", action:false, rights:false, reason};
}

// Compare exact printable inputs and review evidence. No DOM state, file URL,
// browser token or database revision participates in an editorial decision.
export function binding(data, edition) {
  return JSON.stringify([ruleVersion, data, edition.comment, edition.action, edition.rights, edition.correction ?? "",
    edition.id,edition.decision,edition.decidedAt]);
}

export function restoredEdition(input, data, ready, legacy) {
  if (!input) {
    const draft = freshEdition(legacy?.comment ?? "");
    if (legacy?.decision === "pass") draft.reason = "旧版通过记录缺少本版证据，请重新审片。";
    if (legacy?.decision === "reject") {
      draft.decision = "reject"; draft.decidedAt = legacy.decidedAt; draft.binding = binding(data,draft);
    }
    return draft;
  }
  if (input.binding !== binding(data,input) || (input.decision === "pass" && !ready)) {
    return freshEdition(input.comment,"记录与当前版本或证据不符，需重新审片。");
  }
  return input;
}
