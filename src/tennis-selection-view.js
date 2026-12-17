import { compareCandidates, trainingGroup } from "./tennis-selection.js";
import { formatNames, decisions } from "./tennis-review.js";
import { safeInset } from "./tennis-framing.js";
import { visibleText } from "./tennis-copy.js";

function node(tag,text,cls) {
  const item=document.createElement(tag);
  if (text) item.textContent=text;
  if (cls) item.className=cls;
  return item;
}

// Show just the photo window. Crop the raster and the extra strip to the
// actual polygon, then draw the evidence outlines so a cut edge is visible.
function diagram(view,image) {
  const canvas=node("canvas");
  const [a,b,,d]=view.window, w=b.x-d.x, h=d.y-a.y;
  canvas.width=360; canvas.height=288;
  canvas.setAttribute("aria-label",formatNames[view.format]+"照片区与取景证据");
  const c=canvas.getContext("2d");
  const scale=Math.min(336/w,264/h);
  c.translate(180-scale*(b.x+d.x)/2,144-scale*(a.y+d.y)/2);
  c.scale(scale,scale);
  const p=view.placement;
  c.save();
  c.beginPath();
  view.window.forEach(({x,y},i)=>i?c.lineTo(x,y):c.moveTo(x,y));
  c.closePath(); c.clip();
  c.fillStyle="#214a42"; c.fillRect(d.x,a.y,w,h);
  if (image) c.drawImage(image,p.left,p.top,p.width,p.height);
  if (view.reserve) {
    const {edge,px}=view.reserve;
    c.fillStyle="rgba(255,174,75,.66)";
    if (edge==="top") c.fillRect(d.x,a.y,w,px);
    else c.fillRect(b.x-px,a.y,px,h);
  }
  c.restore();
  for (const t of view.targets) {
    const color=t.conflicts.length?"#ff694d":t.kind==="racket"?"#ffe454":"#79e2ff";
    c.strokeStyle=color; c.fillStyle=color; c.lineWidth=4/scale;
    if (t.bounds) {
      const {left,top,right,bottom}=t.bounds;
      const box=[p.left+left*p.width,p.top+top*p.height,(right-left)*p.width,(bottom-top)*p.height];
      c.fillStyle=color+"38"; c.fillRect(...box); c.strokeRect(...box);
    } else {
      c.beginPath(); c.arc(p.left+t.x*p.width,p.top+t.y*p.height,5/scale,0,2*Math.PI); c.fill();
    }
  }
  return canvas;
}

function evidenceText(e) {
  const boxes=[e.referenceBoxes && (e.origin==="合成几何"?"合成框":"参考框")+e.referenceBoxes,
    e.manualBoxes && "人工框"+e.manualBoxes,e.subject && "主体 "+e.subject+" · 关节 "+e.jointCount,
    e.lowCount && "低分另核 "+e.lowCount].filter(Boolean);
  return [e.origin,e.analysis,...boxes].join(" · ");
}

function viewCell(row,view,image,open) {
  const cell=node("div",null,"pick-cell");
  const name=formatNames[view.format], frame=view.frame;
  const badge=frame.initial?"初始试算":frame.id?decisions[frame.decision]:"合成";
  const bad=view.reasons.length>0;
  const status=bad?"需返工":row.missing.length?"待补证据":"可保留";
  const info=node("div");
  info.append(node("b",name+" · "+status,bad?"pick-warn":""),node("small",badge));
  if (bad) info.append(node("p",view.reasons.join("；"),"pick-warn"));
  else if (!row.missing.length) {
    info.append(node("p",view.nearest),node("p","净距 "+Math.round(view.clearancePx)+" px"+
      (view.clearancePx<safeInset-1e-6?" · 贴边":"")+" / "+(view.margin*100).toFixed(1)+"%"));
  }
  if (open) {
    const button=node("button","复核"+name+" →","link-button");
    button.onclick=()=>open(row.key,view.format);
    info.append(button);
  }
  cell.append(diagram(view,image),info);
  return cell;
}

function thumbnail(image) {
  const canvas=node("canvas");
  const ratio=Math.min(1,440/Math.max(image.naturalWidth,image.naturalHeight));
  canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));
  canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
  canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
  return canvas;
}

export function selectionDialog($,download,read,review) {
  const dialog=$("selection-dialog"), group=$("selection-group"), strip=$("selection-strip");
  const first=$("selection-first"), save=$("selection-export"), content=$("selection-content");
  const retained=new Map();
  let live=[], report, run=0;
  function open(key,format) {
    dialog.close();
    void review(key,format);
  }

  function render() {
    const work=["live","imports"].includes(group.value);
    const upload=live.find(item=>item.key==="upload");
    const earlier=[...retained.values()].filter(item=>item.digest!==upload?.digest);
    const inputs=group.value==="imports" ? [upload,...earlier].filter(Boolean)
      : work ? [...live,...earlier] : trainingGroup(group.value==="counter");
    const result=compareCandidates(inputs,{group:group.value,first:first.value,strip:strip.value});
    const describe=pick=>pick?pick.name+"　返工 "+pick.rework+"/2":"无可选片";
    $("selection-baseline").textContent="只按"+formatNames[first.value]+"选片";
    $("selection-single").textContent=describe(result.single);
    $("selection-dual").textContent=describe(result.dual);
    $("selection-next").textContent=result.next;
    $("selection-count").textContent="可比 "+result.evaluated+" / "+result.total+" 张 · 仅构图初筛，授权未知";
    $("selection-rule").textContent=result.rule;
    $("selection-note").textContent=(work?
      "按当前候选和各版取景计算。未建版按初始取景试算。留片只在本页保留导入照的缩略图和当时证据，刷新清空。":
      "合成几何演练 · 无真实照片和模型结果。")+" "+result.rights+"。";
    const list=$("selection-rows");
    list.replaceChildren();
    result.rows.forEach((row,index)=>{
      const input=inputs[index], e=row.evidence;
      const line=node("article",null,"pick-row");
      line.dataset.key=row.key;
      const meta=node("div",null,"pick-meta");
      if (result.dual?.key===row.key) {
        line.classList.add("pick-best");
        meta.append(node("small","双版首选","pick-tag"));
      }
      meta.append(node("h3",row.name));
      if (row.missing.length) meta.append(node("p",row.missing.join(" · "),"pick-warn"));
      line.append(meta);
      if (e) {
        meta.append(node("p",evidenceText(e),"muted"));
        const proof=node("details");
        proof.append(node("summary","来源、署名与版号"),
          node("p",e.width+" × "+e.height+" · "+(e.engine||"无模型依据")),
          node("p",e.sha256?"原片摘要 "+e.sha256.slice(0,12):"原片摘要不可用","mono"),
          node("p","标题 · "+(e.title||"留空")),node("p","署名 · "+(e.credit||"待补")),
          node("p","用途 · "+(visibleText(e.scope)?e.scope:"未填，待核")));
        for (const view of Object.values(row.views)) {
          if (view.frame.id) proof.append(node("p",formatNames[view.format]+" "+view.frame.id,"mono"));
          line.append(viewCell(row,view,input.image,work&&!input.retained ? open : null));
        }
        meta.append(proof);
        if (work && input.digest && (input.key==="upload" || input.retained)) {
          const held=retained.has(input.digest);
          const button=node("button",held?"移除留片":retained.size>=8?"留片已满":"留片再导入");
          button.disabled=!held && retained.size>=8;
          button.onclick=()=>{
            if (held) retained.delete(input.digest);
            else retained.set(input.digest,{...input,key:"held-"+input.digest,retained:true,
              origin:"留片快照",image:thumbnail(input.image)});
            render();
          };
          meta.append(button);
        }
      }
      list.append(line);
    });
    report=result;
    content.hidden=false;
    save.disabled=false;
  }

  save.onclick=()=>{
    const data={...report,exportedAt:new Date().toISOString()};
    download(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}),"MT02-"+report.group+"-selection.json");
  };
  for (const item of [first,strip,group]) item.onchange=render;
  function clear() {
    run++;
    live=[]; report=null;
    content.hidden=save.disabled=true;
    $("selection-rows").replaceChildren();
  }
  dialog.onclose=clear;
  $("open-selection").onclick=async ()=>{
    clear();
    const id=run;
    for (const item of [first,strip,group]) item.disabled=true;
    $("selection-status").textContent="正在读取候选的两版取景…";
    dialog.showModal();
    try {
      const snapshots=await read();
      if (id!==run || !dialog.open) return;
      live=snapshots;
      const hasUpload=live.some(item=>item.key==="upload");
      group.querySelector('[value="imports"]').disabled=!hasUpload;
      if (group.value==="imports" && !hasUpload) group.value="live";
      $("selection-status").textContent="";
      for (const item of [first,strip,group]) item.disabled=false;
      render();
    } catch {
      if (id===run) $("selection-status").textContent="候选数据不完整，请关闭后重试。";
    }
  };
}
