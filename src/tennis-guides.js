import { clamp, edgeNames, inPoster, inspectRegion, safeInset } from "./tennis-framing.js";
import { kindLabels } from "./tennis-regions.js";

// All geometry here is in export pixels. CSS scales only the overlay's viewport.
export function projected(point, p) {
  return {x:p.left + point.x*p.width, y:p.top + point.y*p.height};
}

export function safeWindow({window:[a,b,,d]}, inset = safeInset) {
  const k = (d.x-a.x)/(d.y-a.y);
  const left = y => a.x + k*(y-a.y) + inset*Math.hypot(1,k);
  const top = a.y+inset, bottom = d.y-inset, right = b.x-inset;
  return [{x:left(top), y:top}, {x:right,y:top}, {x:right,y:bottom}, {x:left(bottom),y:bottom}];
}

// Project onto the finite edge, including the diagonal. Its outward normal
// points away from the clockwise photo window, even at a clipped corner.
export function edgeAnchor(point, edge, {window:[a,b,c,d]}, box = null) {
  const [start,end] = {top:[a,b], right:[b,c], bottom:[c,d], left:[d,a], diagonal:[d,a]}[edge];
  const dx = end.x-start.x, dy = end.y-start.y;
  let t = clamp(((point.x-start.x)*dx + (point.y-start.y)*dy)/(dx*dx+dy*dy));
  // A large box may touch the sloping edge with only one corner. In that
  // case the nearest point to the center can lie outside the clipped part.
  if (box) {
    let min=0, max=1;
    for (const [origin,delta,lo,hi] of [[start.x,dx,box.left,box.right],[start.y,dy,box.top,box.bottom]]) {
      if (!delta) continue;
      const u=(lo-origin)/delta, v=(hi-origin)/delta;
      min=Math.max(min,Math.min(u,v)); max=Math.min(max,Math.max(u,v));
    }
    if (min<=max) t=clamp(t,min,max);
  }
  return {x:start.x+dx*t,y:start.y+dy*t,angle:Math.atan2(-dx,dy)*180/Math.PI};
}

export function pointTarget(point,p) {
  const {x,y}=point;
  const metrics=inspectRegion({left:x,right:x,top:y,bottom:y},p);
  // A zero-area box exactly on the edge is still a visible point.
  return {...metrics,x,y,center:projected(point,p),status:inPoster(point,p) ? "inside" : "outside"};
}

export function guideTargets(regions, marks, p) {
  const boxes = regions.map((region,i)=>{
    const {left,top,right,bottom} = region.bounds;
    const x = (left+right)/2, y = (top+bottom)/2;
    return {...region, key:region.markerId == null ? "sample-"+i : "mark-"+region.markerId,
      x,y,center:projected({x,y},p),box:{left:p.left+left*p.width,top:p.top+top*p.height,
        right:p.left+right*p.width,bottom:p.top+bottom*p.height}};
  });
  const dots = marks.filter(m=>!m.bounds).map(m=>({...pointTarget(m,p),key:"mark-"+m.id,origin:"reviewer",
    markerId:m.id,kind:m.kind,name:"#"+m.id+" "+kindLabels[m.kind]}));
  return [...boxes,...dots];
}

// A crop can cut multiple sides while the center is still visible. Group by
// edge to avoid hiding the player's body under a cluster of notifications.
export function edgeHints(targets, layout, focus) {
  const hints = new Map();
  for (const target of targets) {
    for (const edge of target.crossed) {
      const hint = hints.get(edge) ?? {edge,keys:[],names:[]};
      if (!hint.key || target.key===focus) {
        Object.assign(hint,edgeAnchor(target.center,edge,layout,target.box),{key:target.key});
      }
      hint.keys.push(target.key);
      hint.names.push(target.name);
      hints.set(edge,hint);
    }
  }
  return [...hints.values()];
}

// Two simultaneous exits at a corner share an anchor. Move their badges
// along the respective sides, keeping the true coordinates in the result.
export function badgeOffset(hint,hints,{window:[a,b,,d]}) {
  const close = hints.some(h=>h!==hint && Math.hypot(h.x-hint.x,h.y-hint.y)<(b.x-d.x)*.13);
  if (!close) return {x:0,y:0};
  if (hint.edge==="top" || hint.edge==="bottom") {
    return {x:hint.x<(a.x+b.x)/2 ? 1 : -1,y:0};
  }
  const y=hint.y<(a.y+d.y)/2 ? 1 : -1;
  return {x:hint.edge==="diagonal" ? y*(d.x-a.x)/(d.y-a.y) : 0,y};
}

export function gapLabel(target) {
  const gap = Math.abs(target.clearancePx);
  return edgeNames[target.nearest]+(target.status!=="inside" ? "越界 " : " ")+
    (gap>0 && gap<1 ? "<1" : Math.round(gap))+" px";
}

export function cutSummary(region,count) {
  const label=(region.origin==="sample-manual" ? "参考" : "")+region.name;
  const state=region.status==="outside" ? "全在画外" : region.centerInPoster ? "中心仍在画内" : "部分出画";
  return label+" · "+gapLabel(region)+"，"+state+(count>1 ? "（"+count+" 框出画）" : "");
}
