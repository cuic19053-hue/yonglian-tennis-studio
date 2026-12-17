import { corners, edgeNames, inPoster, inspectRegion, safeInset } from "./tennis-framing.js";
import { lowThreshold } from "./tennis-evidence.js";

// Manually measured on the two bundled originals. These are conservative
// envelopes of visible details, never model output or transferable templates.
const guides = {
  serve:[
    ["拍框",.329,.64,.403,.781],
    ["头和上身",.25,.27,.446,.603],
    ["后脚",.163,.652,.248,.767],
    ["前脚",.31,.76,.369,.891],
  ],
  groundstroke:[
    ["拍框",.296,.703,.43,.875],
    ["头和手",.26,.255,.605,.703],
    ["下肢可见部分",.416,.652,.999,1],
  ],
};
export function guideRegions(key) {
  return (guides[key] ?? []).map(([name,left,top,right,bottom],index) => ({
    origin:"sample-manual", name, kind:index ? "limb" : "racket", bounds:{left,top,right,bottom},
  }));
}
export const kindLabels = {racket:"球拍",limb:"肢体",technique:"技术动作"};
export function inspectMarks(guides, marks, placement) {
  const regions = [...guides, ...marks.filter(m => m.bounds).map(m => ({
    origin:"reviewer", markerId:m.id, name:"#"+m.id+" "+kindLabels[m.kind], kind:m.kind, bounds:m.bounds,
  }))].map(r => ({...r,...inspectRegion(r.bounds,placement)}));
  const cut = regions.filter(r => r.status !== "inside");
  const near = regions.filter(r => r.status === "inside" && r.clearancePx < safeInset - 1e-6);
  const outside = marks.filter(m => !inPoster(m,placement));
  return {regions, cut, near, outside};
}

export function regionLabel(r) {
  const prefix = r.origin === "sample-manual" ? "参考框 · " : "";
  const px = gap => (gap > 0 && gap < 1 ? "不足 1" : Math.round(gap)) + " px";
  const status = r.status === "inside" ? "距"+edgeNames[r.nearest]+" "+px(r.clearancePx) :
    (r.status === "outside" ? "全在画外" : "部分出画") + " · " +
    r.crossed.map(e=>edgeNames[e]+"越界 "+px(-r.edgeClearancePx[e])).join("、") + (r.centerInPoster ? "，中心仍在画内" : "");
  return prefix + r.name + "　" + status;
}

export function protectedPoints(guides, marks, joints) {
  return [...guides.flatMap(r => corners(r.bounds)), ...marks.flatMap(m => m.bounds ? corners(m.bounds) : [m]),
    ...joints.filter(j => j.confidence >= lowThreshold)];
}
