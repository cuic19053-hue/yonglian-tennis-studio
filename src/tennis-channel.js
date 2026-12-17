import {frameMetrics, photoPlacement, inPoster} from "./tennis-framing.js";
import {sha256} from "./tennis-delivery.js";

export const channels = {
  square:["方形卡片",1080,1080],
  board:["场边屏",1440,900],
  wide:["横屏",1920,1080],
  story:["竖屏",1080,1920],
  original:["母版原尺寸"],
};
export const defaults = () => ({target:"square",bar:0,pad:true});
export function validSettings(p) {
  return p && typeof p.target==="string" && Object.hasOwn(channels,p.target) &&
    Number.isInteger(p.bar) && p.bar>=0 && p.bar<=30 && typeof p.pad==="boolean";
}

// All rectangles below use the printed poster's pixel coordinates. A defect in
// the poster cannot be fixed by moving that poster within a second viewport.
export function collectEvidence(record,lettering) {
  const {image,poster,crop,review,pose} = record;
  const placement=photoPlacement(frameMetrics({naturalWidth:image.width,naturalHeight:image.height},poster.format),poster.framing);
  const items=[...lettering], omitted=[];
  function add(group,name,origin,b,inside) {
    if (!inside) { omitted.push(name); return; }
    const x=v=>placement.left+v*placement.width, y=v=>placement.top+v*placement.height;
    items.push({group,name,origin,left:x(b.left),right:x(b.right),top:y(b.top),bottom:y(b.bottom)});
  }
  for (const r of crop.regions) {
    add(r.kind==="racket"?"拍框":r.kind==="limb"?"肢体":"动作",r.name,r.origin,r.bounds,r.status==="inside");
  }
  function point(p,group,name,origin,inside) {
    add(group,name,origin,{left:p.x,right:p.x,top:p.y,bottom:p.y},inside);
  }
  for (const p of review.markers) if (!p.bounds) point(p,"单点","#"+p.id,"manual",p.inPoster);
  const {selected,lowThreshold}=pose.assessment;
  const joints=pose.people?.[selected]?.joints??[];
  for (const j of joints) if (j.confidence>=lowThreshold) point(j,"关节",j.name,"model",inPoster(j,placement));
  return {items,omitted,low:joints.filter(j=>j.confidence<lowThreshold).length};
}

const epsilon=1e-6;
function place(bounds,W,H,safe,scale,x,y,mode) {
  const rows=[];
  for (const b of bounds) {
    const distances=[x+b.left*scale,y+b.top*scale,W-x-b.right*scale,H-y-b.bottom*scale];
    const cuts=distances.flatMap((v,i)=>v < -epsilon ? [["左","上","右","下"][i]+Math.ceil(-v-epsilon)] : []);
    const depth=y+b.bottom*scale-safe;
    const covered=safe<H && y+b.top*scale<H && depth>epsilon;
    const margin=Math.floor(Math.min(...distances,-depth)+epsilon);
    rows.push({group:b.group,margin,issue:[cuts.length?"裁"+cuts.join(" / "):"",covered?"底栏":""].filter(Boolean).join(" + ")});
  }
  return {mode,x,y,scale,rows,hits:rows.filter(r=>r.issue).length};
}

// At fixed cover scale the uncropped translation is an interval per axis.
// Intersect each with the interval keeping every marked edge in the usable area.
export function solve(poster,items,settings) {
  if (!validSettings(settings)) throw Error("渠道条件无效，请复位后重试。");
  const {width:w,height:h}=poster;
  const [label,W=w,H=h]=channels[settings.target];
  const safe=H-Math.round(H*settings.bar/100);
  const k=Math.max(W/w,H/h), cx=(W-w*k)/2, cy=(H-h*k)/2;
  const bounds=[];
  for (const b of items) {
    const row=bounds.find(r=>r.group===b.group);
    if (!row) bounds.push({group:b.group,left:b.left,right:b.right,top:b.top,bottom:b.bottom});
    else {
      row.left=Math.min(row.left,b.left); row.top=Math.min(row.top,b.top);
      row.right=Math.max(row.right,b.right); row.bottom=Math.max(row.bottom,b.bottom);
    }
  }
  const before=place(bounds,W,H,safe,k,cx,cy,"center");
  const limits={x:[W-w*k,0],y:[H-h*k,0]};
  for (const b of bounds) {
    limits.x[0]=Math.max(limits.x[0],-b.left*k);
    limits.x[1]=Math.min(limits.x[1],W-b.right*k);
    limits.y[0]=Math.max(limits.y[0],-b.top*k);
    limits.y[1]=Math.min(limits.y[1],safe-b.bottom*k);
  }
  const feasible=Object.values(limits).every(([a,b])=>a<=b+epsilon);
  const clamp=(v,[a,b])=>Math.max(a,Math.min(b,v));
  let after=before;
  if (before.hits && feasible) {
    after=place(bounds,W,H,safe,k,clamp(cx,limits.x),clamp(cy,limits.y),"shift");
  } else if (!feasible && settings.pad) {
    const s=Math.min(W/w,safe/h);
    after=place(bounds,W,H,safe,s,(W-w*s)/2,(safe-h*s)/2,"pad");
  }
  return {label,W,H,safe,bounds,before,after,feasible,limits};
}

export function reportChanges(old,record,after) {
  if (!old) return "";
  if (old.recordSha256===record.recordSha256) return "同版重算 · 已核对母版摘要，渠道仍待人工复核。";
  const changes=[];
  if (old.title!==record.poster.title) changes.push("标题");
  if (old.scope!==record.usageScope) changes.push("用途");
  if (old.credit!==JSON.stringify(record.image.credit)) changes.push("署名");
  if (JSON.stringify(old.framing)!==JSON.stringify(record.poster.framing)) changes.push("取景");
  return "母版已变 · "+(changes.join("、")||"版号、画面或审片记录")+"有变化。沿用渠道条件，重新核对用途与画面。旧单冲突 "+old.hits+" → 本次 "+after.hits+" 类。";
}

export function fingerprint(record,hits) {
  return {source:record.image.sha256,format:record.poster.format,editionId:record.editionId,
    pngSha256:record.pngSha256,recordSha256:record.recordSha256,scope:record.usageScope,
    title:record.poster.title,credit:JSON.stringify(record.image.credit),framing:record.poster.framing,hits};
}
const digest=data=>sha256(new Blob([JSON.stringify(data)]));
export async function packReport(record,settings,evidence,proof) {
  const data={schema:"mt02-channel/v1",status:"仅供校样，渠道用途及可读性待人工复核",
    parent:fingerprint(record,proof.after.hits),settings,evidence,proof};
  const checksum=await digest(data);
  if (!checksum || !record.image.sha256 || !record.recordSha256) throw Error("缺少摘要，请用本机服务重新打开。");
  return {...data,checksum};
}
export async function readReport(file,record) {
  if (file.size>1024*1024) throw Error("渠道单超过 1 MiB，请选包内原始 JSON。");
  let data;
  try { data=JSON.parse(await file.text()); } catch { throw Error("无法读取，请选包内的渠道单.json。"); }
  const {checksum,...body}=data??{};
  if (body.schema!=="mt02-channel/v1" || !validSettings(body.settings) || !body.parent ||
      !Number.isSafeInteger(body.parent.hits) || !checksum || checksum!==await digest(body))
    throw Error("渠道单不完整或被改动，请从原包重新选取。");
  if (!record.image.sha256 || body.parent.source!==record.image.sha256) throw Error("原片不匹配，请先切回同一张照片。");
  if (body.parent.format!==record.poster.format) throw Error("画幅不匹配，请切回原画幅再载入。");
  // Never adopt imported placement, review, scope or model evidence.
  const {target,bar,pad}=body.settings;
  return {settings:{target,bar,pad},parent:body.parent};
}
