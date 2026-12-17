import { edgeNames, safeInset } from "./tennis-framing.js";
import { gapLabel } from "./tennis-guides.js";

// Define one measured field of view in source pixels, then sample the same
// area on the actual output canvas. Neither picture includes UI overlays.
export function lensWindows(image, target, placement, ratio) {
  const w=image.naturalWidth, h=image.naturalHeight, b=target.bounds;
  const width=b ? Math.max((b.right-b.left)*w, (b.bottom-b.top)*h*ratio)/.78 : Math.min(w,h)*.18;
  const height=width/ratio;
  const original={x:target.x*w-width/2, y:target.y*h-height/2, width,height};
  const sx=placement.width/w, sy=placement.height/h;
  const output={x:placement.left+original.x*sx,y:placement.top+original.y*sy,width:width*sx,height:height*sy};
  return {original,output};
}

function sample(canvas,image,window) {
  const ctx=canvas.getContext("2d");
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,window.x,window.y,window.width,window.height,0,0,canvas.width,canvas.height);
}

export function detailDialog($) {
  const dialog=$("detail-dialog");
  let state, targets=[], current, focused;
  function show(key) {
    const index=Math.max(0,targets.findIndex(t=>t.key===key));
    const target=targets[index];
    if (!target) { dialog.close(); return; }
    current=target.key;
    const original=$("lens-original");
    const windows=lensWindows(state.image,target,state.p,original.width/original.height);
    sample(original,state.image,windows.original);
    sample($("lens-output"),$("poster"),windows.output);
    $("lens-name").textContent=target.name;
    const source=target.origin==="sample-manual" ? "样片人工参考" :
      target.origin==="reviewer" ? (target.bounds ? "人工框选" : "人工单点") :
      "模型"+state.scoreLabel+" "+Math.round(100*target.confidence)+"%"+(target.low?" · 低分":"");
    $("lens-source").textContent=source;
    $("lens-format").textContent=state.formatName+" · "+state.p.layout.width+" × "+state.p.layout.height;
    const risk=target.status!=="inside";
    const outcome=target.status==="outside" ? "在画外" : target.status==="partial" ?
      "部分出画"+(target.centerInPoster?"，中心在画内":"，中心在画外") : "在画内";
    $("lens-state").textContent=outcome+" · "+gapLabel(target);
    $("lens-state").dataset.risk=String(risk || target.clearancePx<safeInset-1e-6);
    $("lens-position").textContent="原片"+(target.bounds?"框中心":"位置")+"　横 "+(target.x*100).toFixed(1)+
      "%　纵 "+(target.y*100).toFixed(1)+"%"+(target.crossed.length>1 ? "　越过"+target.crossed.map(e=>edgeNames[e]).join("、") : "");
    $("lens-count").textContent=(index+1)+" / "+targets.length;
    $("lens-prev").disabled=$("lens-next").disabled=targets.length===1;
    $("lens-protect").hidden=!state.protectable || target.low;
  }
  function open(key) {
    if(!targets.length) return;
    show(key);
    dialog.showModal();
  }
  function step(dir) {
    const i=targets.findIndex(t=>t.key===current);
    show(targets[(i+dir+targets.length)%targets.length]?.key);
  }
  $("open-detail").onclick=()=>open(targets[0]?.key);
  $("detail").onclick=()=>open(focused);
  $("lens-prev").onclick=()=>step(-1);
  $("lens-next").onclick=()=>step(1);
  $("lens-protect").onclick=()=>{
    dialog.close();
    $("protect-frame").click();
  };
  dialog.onkeydown=event=>{
    if (event.key==="ArrowLeft" || event.key==="ArrowRight") {
      event.preventDefault();
      step(event.key==="ArrowLeft" ? -1 : 1);
    }
  };
  return (next,marks,joints,active)=>{
    state=next;
    focused=active;
    const flagged=joints.filter(t=>t.low || t.status!=="inside");
    // First item matches the warning in the dock. Keep source order on ties.
    const priority=t=>t.status!=="inside" ? 0 : t.clearancePx<safeInset-1e-6 || t.low ? 1 : 2;
    targets=[...marks,...flagged].sort((a,b)=>priority(a)-priority(b));
    $("open-detail").hidden=targets.length===0;
    if (dialog.open) show(current);
  };
}
