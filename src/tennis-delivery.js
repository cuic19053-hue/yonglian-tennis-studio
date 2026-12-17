import { posterFormats } from "./tennis-framing.js";
import { decisions, formatNames } from "./tennis-review.js";

export async function sha256(blob) {
  if (!crypto.subtle) return null;
  const bytes = await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes), n=>n.toString(16).padStart(2,"0")).join("");
}

// Detect accidental edits or mixed downloads. This is not a digital signature.
async function recordHash(data) {
  return sha256(new Blob([JSON.stringify(data)]));
}
export async function pairRecord(record,png) {
  const pngSha256 = await sha256(png);
  const data = {...record,pngSha256};
  return {...data,recordSha256:await recordHash(data)};
}

export async function verifyPair(png, json, original) {
  if (!png || !json) throw Error("请同时选择一张 PNG 和对应的审片 JSON。");
  if (png.size>24*1024*1024 || json.size>2*1024*1024) throw Error("文件过大，请选择工作台导出的 PNG 和 JSON。");
  let record;
  try { record = JSON.parse(await json.text()); }
  catch { throw Error("审片 JSON 无法读取，请重新选择。"); }
  if (record?.schema!=="mt02-tennis-review/v1" || !Object.hasOwn(posterFormats,record.poster?.format) ||
      !Object.hasOwn(decisions,record.review?.decision) || !/^[a-f0-9]{16}$/.test(record.editionId) ||
      !record.pngSha256 || !record.recordSha256) throw Error("记录缺少版号或校验值，请使用新版原始导出。");
  if (!crypto.subtle) throw Error("当前环境无法校验，请通过本机服务打开。");
  const {recordSha256,...data} = record;
  if (recordSha256 !== await recordHash(data)) throw Error("审片记录发生变化，请找回原始 JSON。");
  const {width,height,format} = record.poster;
  const header = new DataView(await png.slice(0,24).arrayBuffer());
  if (header.byteLength!==24 || header.getUint32(0)!==0x89504e47 || header.getUint32(4)!==0x0d0a1a0a ||
      header.getUint32(16)!==width || header.getUint32(20)!==height || width!==posterFormats[format].width ||
      height!==posterFormats[format].height) throw Error("PNG 格式或尺寸与记录不符，请检查横竖版。");
  if (record.pngSha256 !== await sha256(png)) throw Error("PNG 与记录不匹配，请按版号重选原始文件。");
  if (original) {
    if (original.size>24*1024*1024) throw Error("对照原片超过 24 MiB，请检查是否选错文件。");
    if (!record.image?.sha256) throw Error("PNG 和记录匹配，记录缺少原片摘要，无法核对来源。");
    if (record.image.sha256!==await sha256(original))
      throw Error("PNG 和记录匹配，所选原片不匹配。请核对是否为同名照片或重新压缩过的副本。");
  }
  const {decision,confirmed,blockers,checks} = record.review;
  if ((decision==="pass")!==confirmed || (confirmed && (record.pose?.status!=="done" || !checks?.action ||
      !checks?.rights || blockers?.length!==0 || !record.usageScope?.trim()))) throw Error("记录中的审定状态与证据不符。");
  return {editionId:record.editionId,format,decision,
    info:[formatNames[format],width+" × "+height,record.editionId,decisions[decision],record.usageScope || "未填用途",
      original ? "原片字节一致" : "未比对原片"].join(" · ")};
}
