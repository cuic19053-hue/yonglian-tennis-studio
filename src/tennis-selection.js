import { frameMetrics, photoPlacement, inspectRegion, edgeNames } from "./tennis-framing.js";
import { inspectMarks } from "./tennis-regions.js";
import { printField, visibleText } from "./tennis-copy.js";
import { lowThreshold, names } from "./tennis-evidence.js";
import { formatNames, stateLabels } from "./tennis-review.js";

const formats = Object.keys(formatNames);
const px = value => Math.ceil(Math.max(0, value - 1e-7)) + " px";

// A channel may need extra copy over the photo. The native title and credit
// panels stay outside the window. The strip is a trial, never a poster edit.
function inspectView(input, format, strip, points, common) {
  const {width, height, frames, guides, marks} = input;
  const metrics = frameMetrics({naturalWidth:width, naturalHeight:height},format);
  const frame = frames[format];
  const p = photoPlacement(metrics,frame);
  const [a,b,,d] = p.layout.window;
  const reserve = strip==="top" ? {edge:"top",px:metrics.windowHeight*.2} :
    strip==="right" ? {edge:"right",px:metrics.windowWidth*.2} : null;
  const {regions} = inspectMarks(guides,marks,p);
  const targets = regions.map(r=>({name:r.name,bounds:r.bounds,gaps:r.edgeClearancePx,kind:r.kind}));
  for (const {name,x,y} of points) {
    const {edgeClearancePx} = inspectRegion({left:x,right:x,top:y,bottom:y},p);
    targets.push({name,x,y,gaps:edgeClearancePx,kind:"point"});
  }
  const reasons = [...common];
  if (frame.decision==="reject") reasons.push("本版已退修，请先复核原意见");
  let min = Infinity, nearest = "";
  for (const target of targets) {
    target.conflicts = [];
    for (const [edge,gap] of Object.entries(target.gaps)) {
      const extra = reserve?.edge===edge ? reserve.px : 0;
      const left = gap-extra;
      const label = extra ? "试排标题区" : edgeNames[edge];
      if (left<min) { min=left; nearest=target.name+" · "+label; }
      if (gap < -1e-7) target.conflicts.push(edgeNames[edge]+"越界 "+px(-gap));
      else if (left < -1e-7) target.conflicts.push("压入试排标题区 "+px(-left));
    }
    if (target.conflicts.length) reasons.push(target.name+" · "+target.conflicts.join("、"));
  }
  return {format,frame,window:p.layout.window,placement:{left:p.left,top:p.top,width:p.width,height:p.height},
    reserve,targets,reasons,nearest,clearancePx:targets.length?min:null,
    margin:targets.length?min/Math.min(b.x-d.x,d.y-a.y):null};
}

function evaluate(input,strip) {
  if (input.error) return {key:input.key,name:input.name,missing:[input.error]};
  const {key,name,analysis,subject,guides,marks,credit,title,scope,limitation} = input;
  const people = analysis.people ?? [];
  const index = people.length===1 ? 0 : subject;
  const joints = people[index]?.joints ?? [];
  const strong = joints.filter(j=>j.confidence>=lowThreshold);
  const points = [
    ...marks.filter(m=>!m.bounds).map(m=>({name:"标记 #"+m.id,x:m.x,y:m.y})),
    ...strong.map(j=>({name:names[j.name]??j.name,x:j.x,y:j.y})),
  ];
  const boxes = [...guides,...marks.filter(m=>m.bounds)];
  const missing = [], common = [];
  if (people.length>1 && !people[index]) missing.push("多人未选主体");
  if (!boxes.some(r=>r.kind==="limb") && !strong.length) missing.push("缺主体范围或可靠关节");
  if (!boxes.some(r=>r.kind==="racket")) missing.push("需框选拍框，单点不够");
  if (limitation) common.push(limitation);
  if (typeof credit!=="string" || !visibleText(credit)) common.push("缺摄影署名与许可说明");
  else if (printField("credit",credit).issue) common.push("署名超限，精简后重排");
  if (printField("title",title).issue) common.push("标题无法排印，请修改");
  const views = Object.fromEntries(formats.map(f=>[f,inspectView(input,f,strip,points,common)]));
  const evidence = {width:input.width,height:input.height,sha256:input.digest,origin:input.origin,
    analysis:stateLabels[analysis.status],engine:analysis.engine,subject:people[index]?index+1:null,
    jointCount:strong.length,lowCount:joints.length-strong.length,threshold:lowThreshold,
    referenceBoxes:guides.length,manualBoxes:boxes.length-guides.length,credit,title,scope,limitation};
  return {key,name,evidence,views,missing,common,
    rework:missing.length?null:formats.filter(f=>views[f].reasons.length).length};
}

// The comparison unit is one chosen original and two requested editions.
// Do not count an abstention as a successful delivery or an unknown as zero.
export function compareCandidates(inputs,{first="landscape",strip="none",group="live"}={}) {
  if (!formats.includes(first) || !["none","top","right"].includes(strip)) throw Error("选片条件无效");
  const rows = inputs.map(input=>evaluate(input,strip));
  const known = rows.filter(row=>!row.missing.length);
  function best(order) {
    const score = row=>Math.min(...order.map(f=>row.views[f].margin));
    const winner = known.filter(row=>order.every(f=>!row.views[f].reasons.length))
      .sort((a,b)=>score(b)-score(a))[0];
    return winner ? {key:winner.key,name:winner.name,rework:winner.rework,margin:score(winner)} : null;
  }
  const split = Object.fromEntries(formats.map(f=>[f,best([f])]));
  const dual = best(formats);
  let next = dual ? "复核 "+dual.name+" 的两版实物与用途许可" :
    split.landscape && split.portrait ? "分片建议 · 横版用 "+split.landscape.name+"，竖版用 "+split.portrait.name :
    "先补证据或调整取景 · "+formats.filter(f=>!split[f]).map(f=>formatNames[f]).join("、")+"缺候选";
  let alternative=null;
  if (!dual && strip!=="none") {
    alternative=compareCandidates(inputs,{first,strip:"none",group}).dual;
    if (alternative) next+="。若取消标题加留，可用 "+alternative.name+" 出两版";
  }
  return {schema:"mt02-shortlist/v1",group,first,strip,total:rows.length,evaluated:known.length,
    requested:2,single:split[first],dual,split,withoutExtraTitle:alternative,next,rows,
    rule:"按当前取景或未建版的初始取景。净距除以照片窗包围框短边，双版取较小值，越大越优，同分按输入顺序。每个有冲突的版计一次，证据不足和无候选不计零返工。",
    coordinates:"范围和点按原片左上归一化，画窗与净距按成片像素。试排标题仅用于选片。",
    rights:"仅构图初筛 · 授权未知，未核验用途及肖像许可，不可据此发布"};
}

// Synthetic source geometry, projected through the same two templates as a live draft.
export function trainingGroup(counter=false) {
  function sample(key,name,body,racket) {
    const guides = [body,racket].flatMap((box,i)=>{
      if (!box) return [];
      const [left,top,right,bottom] = box;
      return [{name:i?"拍框":"主体",kind:i?"racket":"limb",origin:"synthetic",bounds:{left,top,right,bottom}}];
    });
    return {key,name:key+" · "+name,origin:"合成几何",width:1200,height:1000,guides,marks:[],
      title:"发球观察",credit:"合成演练",scope:"仅演示",analysis:{status:"idle"},
      frames:{landscape:{x:.5,y:.5,zoom:1},portrait:{x:.5,y:.5,zoom:1.55}}};
  }
  const a = sample("A","截击",[.46,.25,.61,.69],[.72,.34,.86,.5]);
  const b = sample("B","收拍",[.35,.27,.52,.74],[.56,.4,.67,.57]);
  const c = sample("C","反手",[.34,.31,.48,.68],[.22,.32,.3,.46]);
  const d = sample("D","缺拍框",[.39,.22,.56,.69],null);
  return counter ? [a,c] : [a,b,c,d];
}
