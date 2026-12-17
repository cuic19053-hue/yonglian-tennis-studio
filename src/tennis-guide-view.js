import { edgeNames, inPoster, safeInset, sourceOutline } from "./tennis-framing.js";
import { badgeOffset, edgeHints, gapLabel, guideTargets, pointTarget, safeWindow } from "./tennis-guides.js";
import { icon } from "./tennis-icons.js";
import { lowThreshold, names } from "./tennis-evidence.js";
import { detailDialog } from "./tennis-detail.js";

const coords = vertices => vertices.map(({x,y})=>x+","+y).join(" ");
function locate(node, point, layout) {
  node.style.left = point.x/layout.width*100+"%";
  node.style.top = point.y/layout.height*100+"%";
}

// Stable keys preserve keyboard focus and avoid replaying the entry animation
// at every pixel of a drag. Geometry itself is never tweened.
function reconcile(layer, data, create, update) {
  const old = new Map(Array.from(layer.children).map(el=>[el.dataset.key,el]));
  data.forEach((item,i)=>{
    const node = old.get(item.key) ?? create(item);
    node.dataset.key = item.key;
    old.delete(item.key);
    if (layer.children[i] !== node) layer.insertBefore(node,layer.children[i] ?? null);
    update(node,item);
  });
  for (const el of old.values()) el.remove();
}

// Use the original pixels for inspection. The shade follows the inverse of the
// actual print window, so the missing edge can still be seen and identified.
function magnify(canvas, image, target, placement) {
  const w = image.naturalWidth, h = image.naturalHeight, b = target.bounds;
  const scale = b ? .77*Math.min(canvas.width/((b.right-b.left)*w),canvas.height/((b.bottom-b.top)*h)) :
    canvas.width/(Math.min(w,h)*.18);
  const left = canvas.width/2-target.x*w*scale, top = canvas.height/2-target.y*h*scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#102923";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,left,top,w*scale,h*scale);
  const outline = sourceOutline(placement);
  ctx.beginPath();
  for (const {x,y} of outline) ctx.lineTo(left+x*w*scale,top+y*h*scale);
  ctx.closePath();
  ctx.strokeStyle = "#ff6844";
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.rect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = "rgba(48,15,8,.56)";
  ctx.fill("evenodd");
  if (!b) {
    ctx.beginPath();
    ctx.arc(canvas.width/2,canvas.height/2,13,0,2*Math.PI);
    ctx.strokeStyle = "#f6ff8b"; ctx.stroke();
  }
}

export function guideView($) {
  let selection, last, previousImage;
  const list = $("target-list");
  const overlay = $("poster-layer");
  const updateDetail=detailDialog($);
  $("toggle-guides").onclick = () => {
    overlay.hidden = !overlay.hidden;
    $("toggle-guides").setAttribute("aria-pressed",String(!overlay.hidden));
    if ($("main-slot").contains(overlay)) $("guide-key").classList.toggle("off",overlay.hidden);
  };
  list.addEventListener("click",event=>{
    const button = event.target.closest("button");
    if (!button || !last) return;
    selection = button.dataset.key;
    if (overlay.hidden) $("toggle-guides").click();
    render(last);
  });
  function render(state) {
    const {p,image,regions,marks,joints,selected,showRegions} = state;
    if (previousImage!==image || selected!==last?.selected) {
      previousImage = image;
      selection = selected!=null ? "mark-"+selected : null;
    }
    last = state;
    const targets = guideTargets(regions,marks,p);
    const focus = targets.find(t=>t.key===selection) ?? targets.find(t=>t.status!=="inside") ?? targets[0];
    const active = focus?.key;
    const {layout} = p;
    $("poster-guides").setAttribute("viewBox","0 0 "+layout.width+" "+layout.height);
    $("window-polygon").setAttribute("points",coords(layout.window));
    $("projected-points").style.clipPath="polygon("+layout.window.map(({x,y})=>
      x/layout.width*100+"% "+y/layout.height*100+"%").join(",")+")";
    $("safe-line").setAttribute("points",coords(safeWindow(layout)));
    const allJoints = joints.map((joint,id)=>({
      ...pointTarget(joint,p),key:"joint-"+id,origin:"model",name:names[joint.name] ?? joint.name,
      confidence:joint.confidence,low:joint.confidence < lowThreshold,
    }));
    updateDetail(state,targets,allJoints,active);
    const model = state.showJoints ? allJoints : [];
    const boxes = showRegions ? targets.filter(t=>t.bounds && t.status!=="outside" &&
      (t.key===active || t.kind==="racket" || t.status==="partial" || t.origin==="reviewer")) : [];
    reconcile($("projected-boxes"),boxes,()=>document.createElementNS("http://www.w3.org/2000/svg","rect"),(node,t)=>{
      const {left,top,right,bottom} = t.box;
      node.setAttribute("x",left); node.setAttribute("y",top);
      node.setAttribute("width",right-left); node.setAttribute("height",bottom-top);
      node.dataset.status = t.status; node.dataset.origin = t.origin;
      node.dataset.active = String(t.key===active);
    });
    const visiblePoints = [...targets.filter(t=>t.markerId!=null),...model].filter(t=>inPoster(t,p));
    reconcile($("projected-points"),visiblePoints,()=>document.createElement("span"),(node,t)=>{
      node.className = t.origin==="model" ? "projected-joint"+(t.low ? " low":"") : "projected-mark";
      node.textContent = t.origin==="model" ? "" : String(t.markerId);
      locate(node,t.center,layout);
    });
    const hints = edgeHints([...targets,...model],layout,active).map(h=>({...h,target:h.key,key:h.edge}));
    reconcile($("edge-pins"),hints,()=>{
      const el=document.createElement("span"); el.className="edge-pin";
      el.innerHTML='<i>'+icon("arrow")+'</i><b></b>'; return el;
    },(node,h)=>{
      node.dataset.edge = h.edge;
      node.dataset.target = h.target;
      node.dataset.kind = h.keys.every(key=>key.startsWith("joint-")) ? "model" : "crop";
      node.title = h.names.join("、")+" · "+edgeNames[h.edge]+"出画";
      node.querySelector("i").style.transform = "rotate("+h.angle+"deg)";
      node.querySelector("b").textContent = h.keys.length>1 ? String(h.keys.length) : "";
      const offset = badgeOffset(h,hints,layout);
      node.style.setProperty("--dx",offset.x);
      node.style.setProperty("--dy",offset.y);
      locate(node,h,layout);
    });
    $("range-source").textContent = regions.some(t=>t.origin==="sample-manual") ?
      (marks.length ? "参考框 + 人工标记" : "样片人工参考") : marks.length ? "本人标记" : "尚未标注";
    if (!targets.length) {
      list.replaceChildren();
      const info = document.createElement("p");
      info.textContent="请在原片审片中框选拍框、手脚。仅凭单点无法判断完整性。";
      list.append(info);
    } else {
      reconcile(list,targets,()=>{
        const button=document.createElement("button");
        button.innerHTML="<i></i><span></span><small></small>"; return button;
      },(button,t)=>{
        const symbol = t.name.includes("脚") ? "foot" : t.kind;
        if (button.dataset.symbol!==symbol) {
          button.querySelector("i").innerHTML=icon(symbol);
          button.dataset.symbol=symbol;
        }
        button.querySelector("span").textContent=t.name+(t.bounds?"":" · 点");
        button.querySelector("small").textContent=gapLabel(t);
        button.setAttribute("aria-pressed",String(t.key===active));
        button.dataset.status=t.status!=="inside" ? "cut" : t.clearancePx<safeInset-1e-6 ? "near" : "inside";
      });
    }
    for (const [i,box] of Array.from($("regions").children).entries()) {
      box.classList.toggle("focused",showRegions && targets[i]?.key===active);
    }
    $("detail").hidden = !focus;
    if (focus) {
      magnify($("detail-view"),image,focus,p);
      $("detail-title").textContent = focus.name+" · 局部";
      $("detail-gap").textContent = gapLabel(focus);
      $("detail-gap").dataset.cut = String(focus.status!=="inside");
      $("detail-origin").textContent = (focus.bounds ? "框中心 " : "单点 ")+(focus.x*100).toFixed(1)+"%, "+(focus.y*100).toFixed(1)+"%";
    }
  }
  return {render};
}
