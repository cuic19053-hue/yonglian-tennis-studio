import {zipSync,strToU8} from "../node_modules/fflate/esm/browser.js";
import {channels,collectEvidence,defaults,fingerprint,packReport,readReport,reportChanges,solve} from "./tennis-channel.js";
import {decisions,formatNames,stateLabels} from "./tennis-review.js";

// Mirror the template's glyph calls, including maxWidth, right alignment,
// multi-line text, baseline and shear. Only executed when opening the proof.
function measureInk(trace,poster) {
  const masks=new Map(), {width:w,height:h}=poster;
  trace(document.createElement("canvas"),poster,(context,group,args)=>{
    if (!masks.has(group)) {
      const canvas=document.createElement("canvas");
      canvas.width=w; canvas.height=h;
      masks.set(group,canvas.getContext("2d",{willReadFrequently:true}));
    }
    const pen=masks.get(group);
    pen.setTransform(context.getTransform());
    for (const key of ["font","textAlign","textBaseline"]) pen[key]=context[key];
    pen.fillText(...args);
  });
  const boxes=[];
  for (const [group,pen] of masks) {
    const pixels=pen.getImageData(0,0,w,h).data;
    let left=w,top=h,right=0,bottom=0;
    for (let i=3;i<pixels.length;i+=4) if (pixels[i]) {
      const n=i>>2, x=n%w, y=Math.floor(n/w);
      left=Math.min(left,x); right=Math.max(right,x+1);
      top=Math.min(top,y); bottom=Math.max(bottom,y+1);
    }
    if (right>left) boxes.push({group,name:group,origin:"ink",left,top,right,bottom});
    pen.canvas.width=0;
  }
  return boxes;
}

const labels={pad:"完整补边",shift:"平移铺满",center:"居中铺满"};
function describe({before,after,feasible,W,H,safe},poster) {
  const amount=Math.round(100*after.scale/before.scale);
  const offset=v=>Math.round(Math.abs(v)*10)/10;
  const dx=after.x-before.x, dy=after.y-before.y;
  const shift=[dx?(dx<0?"左":"右")+"移 "+offset(dx)+" px":"",dy?(dy<0?"上":"下")+"移 "+offset(dy)+" px":""].filter(Boolean).join("、");
  const action=after.hits?"铺满无法兼顾 · 退回改版":after.mode==="pad"?"改用补边 · 保留整张母版":
    after.mode==="shift"?"只需"+shift:"沿用居中铺满";
  const note=!feasible?(after.hits?"允许补边，或换投放画幅。仅平移无法保留全部已标范围。":
    "铺满无解。图文缩至铺满的 "+amount+"%，请按实际观看距离复核小字。"):
    after.mode==="shift"?"按最小位移避开冲突，贴边处请人工复核。":"已测范围未新增裁切，仍需逐项复核。";
  const visible=[Math.max(0,-after.x/after.scale),Math.max(0,-after.y/after.scale),
    Math.min(poster.width,(W-after.x)/after.scale),Math.min(poster.height,(safe-after.y)/after.scale)];
  return {action,note,visible:visible.map(Math.round).join(" / ")};
}
function sourceFacts(record,evidence) {
  const {review,pose,image,usageScope,crop}=record;
  const reasons=[...review.blockers,...review.warnings];
  if (crop.sourceLimitation) reasons.unshift("先换原片。");
  if (evidence.omitted.length) reasons.unshift("母版已裁 "+evidence.omitted.join("、")+"，请先修母版。");
  if (evidence.low) reasons.push("低分关节 "+evidence.low+" 个未计入，请人工核对。");
  if (!crop.regions.some(r=>r.kind==="limb")) reasons.push("缺肢体范围，请人工核对。");
  return {
    parent:"母版 · "+decisions[review.decision]+" / "+stateLabels[pose.status],
    issues:reasons.join(" ")||"请对照原片复核完整拍框、手脚与文字。",
    scope:"原用途　"+(usageScope||"未填")+"　·　"+(review.checks.rights?"母版已人工核对":"母版许可未核对"),
    credit:image.credit.statement || [image.credit.artist,image.credit.license].filter(Boolean).join(" · ") || "缺少署名",
  };
}
function status(row) {
  return row.issue || (row.margin<=0?"贴边":"余 "+row.margin);
}

function priority(record,evidence) {
  const {review,pose,crop}=record;
  if (crop.sourceLimitation) return "原片不全 · 先换图，补边无法恢复缺失动作";
  if (evidence.omitted.length) return "母版已裁 · 先修取景，再核渠道";
  if (review.decision==="reject") return "母版已退修 · 请先处理退修意见";
  if (review.blockers.length) return review.blockers[0];
  if (pose.status!=="done" || !review.confirmed) return "母版仍待人工审片";
  return "母版已审定 · 本次渠道仍待复核";
}
function renderProof(c,png,{W,H,safe},p) {
  c.width=W;c.height=H;
  const ctx=c.getContext("2d"); ctx.fillStyle="#192f2b";ctx.fillRect(0,0,W,H);
  ctx.drawImage(png,p.x,p.y,png.width*p.scale,png.height*p.scale);
  if (safe<H) { ctx.fillStyle="#921c24cc";ctx.fillRect(0,safe,W,H-safe); }
}

// Previews in the receipt are illustrations only. Neither overlay, bounds nor
// any channel transform is baked into the verified master PNG.
function sheet(png,record,report) {
  const {proof,settings,evidence}=report;
  const {W,H,label,before,after}=proof;
  const {action,note,visible}=describe(proof,record.poster);
  const {parent,issues,scope,credit}=sourceFacts(record,evidence);
  const doc=document.implementation.createHTMLDocument("渠道校样 · 待人工复核");
  const write=(tag,value,root=doc.body)=>{
    const el=doc.createElement(tag);el.textContent=value;root.append(el);return el;
  };
  const viewport=doc.createElement("meta");
  viewport.name="viewport";viewport.content="width=device-width,initial-scale=1";doc.head.append(viewport);
  write("style","body{margin:24px auto;padding:0 16px;max-width:960px;overflow-wrap:anywhere;color:#103e32;font:16px/1.55 sans-serif}h1{font-size:24px}section{display:flex;align-items:start;gap:15px}figure{margin:0;flex:1;min-width:0}img{display:block;width:100%}b{background:#e5f5cc}p{border-bottom:1px solid #bacfc7;padding-bottom:8px}table{width:100%;text-align:left;font-size:14px}td{background:#edf4ef;padding:5px}",doc.head);
  write("h1","渠道校样　/　"+label+" "+W+" × "+H+"　·　待人工复核");
  write("p",record.poster.title+"　·　"+formatNames[record.poster.format]+" "+record.editionId+"　·　"+parent);
  write("b",priority(record,evidence));
  write("h3",action+"　"+before.hits+" → "+after.hits+" 类渠道冲突");
  write("p",note+" 底栏模拟 "+settings.bar+"%。"+(settings.pad?"允许补边。":"要求铺满。"));
  const pair=write("section","");
  for (const [i,p] of [before,after].entries()) {
    const fig=write("figure","",pair);
    write("figcaption",i?"02　"+labels[p.mode]:"01　居中铺满",fig);
    const c=document.createElement("canvas");
    renderProof(c,png,proof,p);
    write("img","",fig).src=c.toDataURL("image/png");
  }
  const table=write("table","");
  for (const row of [["保护对象 / px","居中","调整"],...before.rows.map((r,i)=>[r.group,status(r),status(after.rows[i])])]) {
    const tr=write("tr","",table);
    for (const v of row) write("td",v,tr);
  }
  write("p","母版可见区（左 / 上 / 右 / 下）约 "+visible+" px。只检查已标范围，点不能代表完整轮廓。");
  write("p","美编复排　以投放画幅左上为原点，将母版等比缩放到原尺寸的 "+(after.scale*100).toFixed(3)+
    "%，左上放在 ("+after.x.toFixed(2)+", "+after.y.toFixed(2)+") px。底栏自 "+proof.safe+" px 起。"+
    (after.hits?"仍有冲突，先改版再交付。":"贴边和小字须在终端复核。"));
  write("p",issues);
  write("p","署名　"+credit+"　"+scope+"。渠道用途、完整动作与可读性仍需复核，校样不授予发布许可。");
  write("p","改稿后在工作台打开同原片、同画幅，用「渠道校样 → 载入渠道单」重算。母版 PNG 与审片记录可回工作台验包。");
  write("small","母版 SHA-256　"+record.pngSha256);
  doc.documentElement.lang="zh-CN";
  return "<!doctype html>"+doc.documentElement.outerHTML;
}

export function setupChannel({$,download,snapshot}) {
  const node=id=>$("channel-"+id), dialog=node("dialog");
  const views=[...dialog.querySelectorAll(".ch-view")];
  const target=node("target"),bar=node("bar"),pad=node("pad"),list=node("list");
  const saved=new Map();
  let generation=0, current=null, focus="", settings, previous, proof, busy=false;
  function inspect(adjusted) {
    const p=adjusted?proof.after:proof.before;
    const scroller=node("scroll"), el=scroller.querySelector("canvas");
    renderProof(el,current.bitmap,proof,p);
    if (!node("loupe").open) node("loupe").showModal();
    node("a").setAttribute("aria-pressed",String(!adjusted));
    node("b").setAttribute("aria-pressed",String(adjusted));
    const b=proof.bounds.find(r=>r.group===focus);
    const row=p.rows.find(r=>r.group===focus);
    const x=p.x+b.left*p.scale, y=p.y+b.top*p.scale;
    scroller.scrollLeft=x-Math.max(12,(scroller.clientWidth-(b.right-b.left)*p.scale)/2);
    scroller.scrollTop=y-Math.max(12,(scroller.clientHeight-(b.bottom-b.top)*p.scale)/2);
    node("caption").textContent=focus+" · "+labels[p.mode]+" · "+status(row)+"（单位 px）　"+
      (focus==="署名"?sourceFacts(current.record,current.evidence).credit:focus==="标题"?current.record.poster.title:"");
  }
  node("inspect").onclick=()=>inspect(true);
  node("a").onclick=()=>inspect(false);
  node("b").onclick=()=>inspect(true);
  node("loupe").onclose=()=>{node("scroll").querySelector("canvas").width=0};
  for (const [key,[label,w,h]] of Object.entries(channels)) target.add(new Option(label+(w?"　"+w+" × "+h:""),key));
  function setControls(value) {
    target.value=value.target;bar.value=value.bar;pad.checked=value.pad;
  }
  function message(value,failed=false) {
    node("status").textContent=value;
    node("status").dataset.error=String(failed);
    if (value) dialog.scrollTop=0;
  }
  function lock(value) {
    busy=value;
    for (const control of [target,bar,pad,node("reset"),node("export"),node("import")]) control.disabled=value;
  }
  function locate() {
    const {W,H,before,after}=proof;
    const items=current.evidence.items.filter(b=>b.group===focus);
    [...list.children].forEach(el=>el.setAttribute("aria-pressed",String(el.dataset.group===focus)));
    views.forEach((view,i)=>{
      const p=i?after:before,frame=view.querySelector(".ch-frame");
      const row=p.rows.find(r=>r.group===focus);
      frame.dataset.cut=String(!!row?.issue);
      const arrows=view.querySelector(".ch-arrows");
      frame.replaceChildren();arrows.replaceChildren();
      const {width,height}=current.record.poster;
      for (const item of items) {
        const box=document.createElement("span");
        const l=(p.x+item.left*p.scale)/W,t=(p.y+item.top*p.scale)/H;
        const r=(p.x+item.right*p.scale)/W,b=(p.y+item.bottom*p.scale)/H;
        const limit=v=>Math.max(0,Math.min(1,v));
        // The image and all boxes have one positioning parent, including during transitions.
        Object.assign(box.style,{left:item.left/width*100+"%",top:item.top/height*100+"%",
          width:(item.right-item.left)/width*100+"%",height:(item.bottom-item.top)/height*100+"%"});
        frame.append(box);
        if (b<=0 || t>=1 || r<=0 || l>=1) {
          const arrow=document.createElement("span");
          arrow.className="ch-away";
          const inset=v=>"clamp(15px, "+limit(v)*100+"%, 100% - 15px)";
          arrow.style.left=inset((l+r)/2);arrow.style.top=inset((t+b)/2);
          arrow.textContent=b<=0?"↑":t>=1?"↓":r<=0?"←":"→";
          arrows.append(arrow);
        }
      }
    });
    const item=items[0];
    node("inspect").disabled=!item;
    node("inspect").textContent="原大对照 · "+focus;
    const origins=[...new Set(items.map(b=>({ink:"模板字形外框",model:"主体关节点","sample-manual":"样片人工参考"}[b.origin]||"人工标记")))];
    node("focus").textContent=item?origins.join("、")+(items.length>1?" · "+items.length+" 处":"")+
      (item.origin==="ink"?"，请复核小字。":"，单点不证明完整。"):"点选上方条目定位。";
  }
  function refresh() {
    const {record,evidence,key}=current;
    settings={target:target.value,bar:+bar.value,pad:pad.checked};
    proof=solve(record.poster,evidence.items,settings);
    node("margin").disabled=!evidence.items.length;
    const {W,H,before,after,safe}=proof;
    const {action,note,visible}=describe(proof,record.poster);
    node("percent").value=settings.bar+"%";
    node("mode").textContent="02　"+labels[after.mode];
    for (const [i,p] of [before,after].entries()) {
      const el=node(i?"after":"before"),view=views[i], paper=view.querySelector(".ch-paper");
      el.textContent="冲突 "+p.hits+" 类";el.dataset.hit=String(!!p.hits);
      view.style.setProperty("--ratio",W/H);
      Object.assign(paper.style,{width:100*record.poster.width*p.scale/W+"%",height:100*record.poster.height*p.scale/H+"%",
        left:100*p.x/W+"%",top:100*p.y/H+"%"});
      const overlay=view.querySelector(".ch-overlay");
      overlay.style.height=(H-safe)/H*100+"%";
      overlay.textContent=settings.bar>=11?"底栏 "+settings.bar+"%":"";
    }
    node("result").textContent=action;
    node("next").textContent=note;
    node("result").parentNode.parentNode.dataset.conflict=String(!!after.hits);
    const changed=reportChanges(previous,record,after);
    node("change").textContent=changed;
    node("change").hidden=!changed;
    node("math").textContent="调整后母版可见区约 "+visible+" px（左 / 上 / 右 / 下）。底栏上沿 "+safe+" px。"+
      "裁表示越过对应边的距离，余表示最近净距，向下取整。各类按外框合并计一次。只计母版内范围及达阈值的已选主体关节。";
    if (!list.children.length) for (const r of before.rows) {
      const btn=document.createElement("button");
      btn.dataset.group=r.group;
      btn.append(...[r.group,"",""].map(v=>{ const span=document.createElement("span");span.textContent=v;return span; }));
      btn.onclick=()=>{focus=r.group;locate()};
      list.append(btn);
    }
    [...list.children].forEach((btn,i)=>{
      [before,after].forEach((p,n)=>{
        btn.children[n+1].textContent=status(p.rows[i]);
        btn.children[n+1].dataset.hit=String(!!p.rows[i].issue);
      });
    });
    if (!focus) focus=before.rows.find(r=>r.group==="署名"&&r.issue)?.group||before.rows.find(r=>r.issue)?.group||before.rows[0]?.group;
    locate();
    if (key) saved.set(key,{settings,parent:fingerprint(record,after.hits)});
  }
  for (const control of [target,bar,pad]) control.oninput=()=>{message("");refresh()};
  node("margin").onclick=()=>{
    const {W,safe,after}=proof, items=current.evidence.items;
    const edge=(key,offset,min)=> (min?Math.floor:Math.ceil)(
      (min?Math.min:Math.max)(...items.map(b=>b[key]*after.scale+offset)));
    window.ylOpenTrial({w:W,h:Math.floor(safe),x:edge("left",after.x,true),y:edge("top",after.y,true),
      right:edge("right",after.x,false),bottom:edge("bottom",after.y,false),margin:16},
      "已扣底栏，按调整后的图文外框向外取整。留白暂按 16 像素。");
  };
  node("reset").onclick=()=>{previous=null;focus="";setControls(defaults());message("");refresh()};
  $("open-channel").onclick=async()=>{
    if (dialog.open) return;
    const token=++generation;
    node("body").hidden=true;
    dialog.showModal();message("正在核对母版和字形…");
    try {
      const {pending,trace}=snapshot();
      const {record,png}=await pending;
      if (generation!==token) return;
      const evidence=collectEvidence(record,measureInk(trace,record.poster));
      const bitmap=await createImageBitmap(png);
      if (generation!==token) {bitmap.close();return}
      const key=record.image.sha256 && record.image.sha256+"/"+record.poster.format;
      current={record,png,bitmap,evidence,key};
      for (const view of views) {
        const canvas=view.querySelector("canvas");
        canvas.width=bitmap.width;canvas.height=bitmap.height;
        canvas.getContext("2d").drawImage(bitmap,0,0);
      }
      const cached=saved.get(key);
      setControls(cached?.settings??defaults());
      previous=cached?.parent.recordSha256!==record.recordSha256?cached?.parent:null;
      const facts=sourceFacts(record,evidence);
      node("priority").textContent=priority(record,evidence);
      node("id").textContent=formatNames[record.poster.format]+" / "+record.editionId;
      node("parent").textContent=facts.parent;node("issues").textContent=facts.issues;
      node("rights").textContent=facts.scope+"　·　"+facts.credit;
      list.replaceChildren();focus="";dialog.querySelector("details").open=false;
      refresh();lock(false);message("");node("body").hidden=false;dialog.scrollTop=0;
      target.focus({preventScroll:true});
    } catch {
      if (generation===token) message("无法生成校样。请返回工作台重新载入母版，再打开校样。",true);
    }
  };
  dialog.addEventListener("close",()=>{
    if (dialog.open) return;
    generation++;current?.bitmap.close();current=null;
    for (const view of views) view.querySelector("canvas").width=0;
  });
  node("import").onclick=()=>node("file").click();
  node("file").onchange=async event=>{
    const file=event.target.files[0];event.target.value="";
    if (!file || busy || !current) return;
    const token=generation;lock(true);
    try {
      const imported=await readReport(file,current.record);
      if (generation!==token) return;
      previous=imported.parent;setControls(imported.settings);focus="";refresh();
      message("已按当前母版重算。只读取渠道条件，不沿用旧审片或许可。");
    } catch (error) {if (generation===token) message(error.message,true)}
    finally {if (generation===token) lock(false)}
  };
  node("export").onclick=async()=>{
    if (busy || !current) return;
    const token=generation;lock(true);
    try {
      const {record,evidence,bitmap,png}=current;
      const report=await packReport(record,settings,evidence,proof);
      const bytes=await png.arrayBuffer();
      if (generation!==token) return;
      const json=data=>strToU8(JSON.stringify(data,null,2));
      const files={"母版.png":new Uint8Array(bytes),"审片记录.json":json(record),
        "渠道单.json":json(report),"校样对照.html":strToU8(sheet(bitmap,record,report))};
      download(new Blob([zipSync(files,{level:0})],{type:"application/zip"}),"校样待核-"+record.editionId+"-"+settings.target+".zip");
      message("校样包已生成。解压打开「校样对照.html」，改稿后载入「渠道单.json」。");
    } catch (error) {if (generation===token) message("未生成校样包。"+error.message+" 请重新打开校样重试。",true)}
    finally {if (generation===token) lock(false)}
  };
}
